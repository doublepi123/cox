import {
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
  DEFAULT_PREVIEW_APPEARANCE,
  DEFAULT_PREVIEW_ZOOM_FACTOR,
  EnvironmentId,
  FILL_PREVIEW_VIEWPORT,
  ThreadId,
} from "@t3tools/contracts";
import { type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";

import type { PreviewableServer } from "./useDiscoveredLocalServers";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(async (_tabId: string, _url: string): Promise<void> => undefined),
  rememberPreviewUrl: vi.fn(),
  readPreparedConnection: vi.fn(() => ({ httpBaseUrl: "http://172.25.85.75:3773" })),
  readEnvironmentScope: vi.fn((_environmentId?: unknown, _scope?: unknown) => true),
  setAnnotationSendEnabled: vi.fn(async (_tabId: string, _enabled: boolean): Promise<void> => {}),
  cancelPickElement: vi.fn(async (_tabId: string) => undefined),
  openPictureInPicture: vi.fn(async (_tabId: string): Promise<void> => undefined),
  closePictureInPicture: vi.fn(async (_tabId: string): Promise<void> => undefined),
  pickElement: vi.fn(),
  addPreviewAnnotation: vi.fn(),
  addImage: vi.fn(),
  pictureInPicture: false,
  showEmptyState: false,
  loading: false,
  nativeServerTab: false,
  idleServerTab: false,
  streamedServerTab: false,
  serverEpoch: null as string | null,
  servers: [] as PreviewableServer[],
  recordingTabIds: new Set<string>(),
  recordingRuntimeTabId: null as string | null,
  recordVisitForThread: vi.fn(),
  openExternal: vi.fn(async (_url: string): Promise<void> => undefined),
}));

const STUB_BROWSER_DEFAULTS = {
  viewport: FILL_PREVIEW_VIEWPORT,
  zoomFactor: DEFAULT_PREVIEW_ZOOM_FACTOR,
  appearance: DEFAULT_PREVIEW_APPEARANCE,
  autoShowFloatingPreview: true,
  profiles: BUILT_IN_BROWSER_PROFILES,
  profileId: DEFAULT_BROWSER_PROFILE_ID,
};
vi.mock(import("~/browserHistoryStore"), async (original) => ({
  ...(await original()),
  recordVisitForThread: mocks.recordVisitForThread,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readPreparedConnection: mocks.readPreparedConnection as never,
  readEnvironmentScope: mocks.readEnvironmentScope,
  useEnvironmentScope: mocks.readEnvironmentScope,
}));
vi.mock(import("~/browser/browserDefaults"), async (original) => ({
  ...(await original()),
  useBrowserDefaults: () => STUB_BROWSER_DEFAULTS,
  getBrowserDefaults: () => STUB_BROWSER_DEFAULTS,
}));
vi.mock(import("~/previewStateStore"), async (original) => ({
  ...(await original()),
  rememberPreviewUrl: mocks.rememberPreviewUrl,
  useThreadPreviewState: (() => ({
    activeTabId: "tab-1",
    serverEpoch: mocks.serverEpoch,
    desktopByTabId: {
      "tab-1": {
        hasWebContents: true,
        canGoBack: false,
        canGoForward: false,
        loading: mocks.loading,
        zoomFactor: 1,
        pictureInPicture: mocks.pictureInPicture,
        colorScheme: "system",
        audioMuted: false,
        audible: false,
        controller: "none",
      },
    },
    recentlySeenUrls: [],
    sessions: mocks.idleServerTab
      ? {
          "tab-1": {
            threadId: "thread-1",
            tabId: "tab-1",
            runtime: "server",
            navStatus: { _tag: "Idle" },
            canGoBack: false,
            canGoForward: false,
            updatedAt: "2026-07-13T00:00:00.000Z",
          },
        }
      : mocks.showEmptyState
        ? {}
        : {
            "tab-1": {
              threadId: "thread-1",
              tabId: "tab-1",
              runtime: mocks.nativeServerTab || mocks.streamedServerTab ? "server" : "desktop",
              navStatus: { _tag: "Success", url: "http://example.com/", title: "Example" },
              canGoBack: false,
              canGoForward: false,
              updatedAt: "2026-07-13T00:00:00.000Z",
            },
          },
  })) as never,
}));
vi.mock(import("~/connection/catalog"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  const catalogValueAtom = Atom.make({
    isReady: true,
    entries: new Map([[EnvironmentId.make("environment-1"), { target: { label: "WSL" } }]]),
  });
  return {
    ...actual,
    environmentCatalog: {
      ...actual.environmentCatalog,
      catalogValueAtom: catalogValueAtom as never,
    },
  };
});
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentHttpBaseUrl: () => "http://172.25.85.75:3773",
  usePrimaryEnvironmentId: () => null,
}));
vi.mock(import("~/localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: () => ({ shell: { openExternal: mocks.openExternal } }) as never,
}));
vi.mock(import("./useDiscoveredLocalServers"), async (original) => ({
  ...(await original()),
  useDiscoveredLocalServers: () => mocks.servers,
}));
vi.mock(import("./usePreviewSession"), async (original) => ({
  ...(await original()),
  usePreviewSession: () => {},
}));

vi.mock(import("~/browser/previewRuntime"), async (original) => ({
  ...(await original()),
  useRendersServerTabNatively: () => mocks.nativeServerTab,
}));

vi.mock(import("~/browser/browserViewportActions"), { spy: true });

import { useComposerDraftStore } from "~/composerDraftStore";
import { browserMiniPlayerSource, usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { dispatchPreviewAction } from "./previewActionBus";
import { PreviewView } from "./PreviewView";
import { ToastProvider } from "~/components/ui/toast";

const TEST_THREAD_REF = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
} as const;

function view(onSendAnnotation?: ComponentProps<typeof PreviewView>["onSendAnnotation"]) {
  return (
    <PreviewView
      threadRef={TEST_THREAD_REF}
      tabId="tab-1"
      visible
      {...(onSendAnnotation ? { onSendAnnotation } : {})}
    />
  );
}

// The mocked modules and stores are shared by the whole file, so every test starts by
// resetting them.
function setup() {
  vi.clearAllMocks();
  mocks.readEnvironmentScope.mockReset().mockReturnValue(true);
  mocks.setAnnotationSendEnabled.mockReset().mockResolvedValue(undefined);
  mocks.pickElement.mockReset();
  mocks.pictureInPicture = false;
  mocks.showEmptyState = false;
  mocks.loading = false;
  mocks.nativeServerTab = false;
  mocks.idleServerTab = false;
  mocks.streamedServerTab = false;
  mocks.serverEpoch = null;
  mocks.servers = [];
  mocks.recordingTabIds = new Set();
  mocks.recordingRuntimeTabId = null;
  mocks.openExternal.mockReset().mockResolvedValue(undefined);
  useComposerDraftStore.setState({
    addPreviewAnnotation: mocks.addPreviewAnnotation,
    addImage: mocks.addImage,
  });
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
}

describe("PreviewView", () => {
  it("floats a reopened browser in one click", async () => {
    setup();
    mocks.nativeServerTab = true;
    const panels = useRightPanelStore.getState();
    using _panel = { [Symbol.dispose]: () => useRightPanelStore.setState(panels, true) };
    panels.openBrowser(TEST_THREAD_REF, "tab-1");
    const source = browserMiniPlayerSource("tab-1");
    usePreviewMiniPlayerStore.getState().open(TEST_THREAD_REF, source);
    await using screen = await render(view());
    const float = screen.getByRole("button", { name: /float(ing)? preview/i });
    await expect.element(float).toHaveAttribute("aria-pressed", "false");
    await float.click();
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, TEST_THREAD_REF)
        .isOpen,
    ).toBe(false);
    expect(
      Object.values(usePreviewMiniPlayerStore.getState().byThreadKey).map((entry) => entry.source),
    ).toEqual([source]);
  });

  it.each(["mailto:alice@example.com", "http://"])(
    "reports rejected address %s without navigating or recording it",
    async (address) => {
      setup();
      await using _screen = await render(<ToastProvider timeout={0}>{view()}</ToastProvider>);
      const input = page.getByPlaceholder("Search or enter URL");
      await input.fill(address);
      await userEvent.keyboard("{Enter}");

      await expect.element(page.getByText("Could not open this address")).toBeVisible();
      await expect.element(page.getByText("Enter an http or https URL.")).toBeVisible();
      expect(mocks.navigate).not.toHaveBeenCalled();
      expect(mocks.recordVisitForThread).not.toHaveBeenCalled();
      await userEvent.click(page.getByRole("button", { name: "Dismiss notification" }));
    },
  );

  it("disables Float preview over chat on an idle server tab until a page loads", async () => {
    setup();
    mocks.idleServerTab = true;
    await using screen = await render(view());
    await expect
      .element(page.getByRole("button", { name: "Float preview over chat" }))
      .toBeDisabled();

    mocks.idleServerTab = false;
    mocks.streamedServerTab = true;
    await screen.rerender(view());
    await expect
      .element(page.getByRole("button", { name: "Float preview over chat" }))
      .toBeEnabled();
  });

  it("places local servers below the idle server control strip without reserving space elsewhere", async () => {
    setup();
    mocks.idleServerTab = true;
    mocks.servers = Array.from({ length: 6 }, (_, index) => {
      const port = 3000 + index;
      const url = `http://localhost:${port}`;
      return {
        host: "localhost",
        port,
        url,
        requestedUrl: url,
        processName: `server-${index}`,
        pid: 1000 + index,
        terminal: null,
        source: "scanner" as const,
      };
    });
    const container = document.createElement("div");
    container.style.cssText = "width: 390px; height: 260px; display: flex;";
    await using screen = await render(view(), { container });

    const controller = screen.container.querySelector<HTMLElement>("[data-browser-controller]")!;
    await expect.element(page.getByRole("status")).toBeVisible();
    expect(getComputedStyle(controller).visibility).toBe("visible");
    const controllerBottom = controller.getBoundingClientRect().bottom;

    const heading = screen.getByRole("heading", { name: "Local servers" });
    const firstServer = screen.getByRole("button", { name: /localhost:3000/ });
    const headingElement = heading.element();
    const firstServerElement = firstServer.element();
    expect(headingElement.getBoundingClientRect().top).toBeGreaterThanOrEqual(controllerBottom);
    expect(firstServerElement.getBoundingClientRect().top).toBeGreaterThanOrEqual(controllerBottom);
    expect(getComputedStyle(headingElement).visibility).toBe("visible");
    expect(getComputedStyle(firstServerElement).visibility).toBe("visible");
    const firstServerRect = firstServerElement.getBoundingClientRect();
    const hit = document.elementFromPoint(
      firstServerRect.left + firstServerRect.width / 2,
      firstServerRect.top + firstServerRect.height / 2,
    );
    expect(hit).not.toBeNull();
    await expect.element(firstServer).toBeDisabled();
    expect(hit).toBe(firstServerElement.parentElement);

    const scroller = [...screen.container.querySelectorAll<HTMLElement>("div")].find(
      (element) => getComputedStyle(element).overflowY === "auto",
    );
    expect(scroller).toBeDefined();
    const scrollerTop = scroller!.getBoundingClientRect().top;
    expect(scrollerTop).toBeGreaterThanOrEqual(controllerBottom);
    expect(scroller!.scrollHeight).toBeGreaterThan(scroller!.clientHeight);
    scroller!.scrollTop = 80;
    expect(scroller!.scrollTop).toBeGreaterThan(0);
    expect(scroller!.getBoundingClientRect().top).toBeGreaterThanOrEqual(controllerBottom);

    mocks.idleServerTab = false;
    mocks.showEmptyState = true;
    await screen.rerender(view());
    expect(screen.container.querySelector("[data-browser-controller]")).toBeNull();
    const otherScroller = [...screen.container.querySelectorAll<HTMLElement>("div")].find(
      (element) => getComputedStyle(element).overflowY === "auto",
    );
    expect(otherScroller).toBeDefined();
    const otherHeading = screen.getByRole("heading", { name: "Local servers" });
    const otherFirstServer = screen.getByRole("button", { name: /localhost:3000/ });
    expect(otherScroller!.getBoundingClientRect().top).toBeLessThan(scrollerTop);
    expect(otherHeading.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
      otherScroller!.getBoundingClientRect().top,
    );
    expect(getComputedStyle(otherHeading.element()).visibility).toBe("visible");
    expect(getComputedStyle(otherFirstServer.element()).visibility).toBe("visible");
    const otherFirstServerRect = otherFirstServer.element().getBoundingClientRect();
    const otherHit = document.elementFromPoint(
      otherFirstServerRect.left + otherFirstServerRect.width / 2,
      otherFirstServerRect.top + otherFirstServerRect.height / 2,
    );
    expect(otherHit).not.toBeNull();
    expect(otherFirstServer.element().contains(otherHit)).toBe(true);
  });

  it("focuses the address bar each time the focus-url shortcut fires", async () => {
    setup();
    await using _screen = await render(view());
    const address = page.getByRole("textbox");

    act(() => dispatchPreviewAction("focus-url"));
    await expect.element(address).toHaveFocus();

    (address.element() as HTMLInputElement).blur();
    await expect.element(address).not.toHaveFocus();
    act(() => dispatchPreviewAction("focus-url"));
    await expect.element(address).toHaveFocus();
  });

  it("offers Copy URL and Open in system browser from the Preview menu for a live page", async () => {
    setup();
    mocks.nativeServerTab = true;
    mocks.readEnvironmentScope.mockReturnValue(false);
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using screen = await render(<ToastProvider timeout={0}>{view()}</ToastProvider>);

    expect(
      screen.container.querySelector('button[aria-label="Open in system browser"]'),
    ).not.toBeNull();

    await userEvent.click(page.getByRole("button", { name: "Preview menu" }));
    const copyItem = page.getByRole("menuitem", { name: "Copy URL" });
    await expect.element(copyItem).toBeEnabled();
    await userEvent.click(copyItem);
    expect(write).toHaveBeenCalledWith("http://example.com/");
    await expect.element(page.getByText("Copied", { exact: true })).toBeVisible();
    expect(page.getByText("Copied", { exact: true }).elements()).toHaveLength(1);
    await page.getByRole("button", { name: "Dismiss notification" }).click();

    await userEvent.click(page.getByRole("button", { name: "Preview menu" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Open in system browser" }));
    expect(mocks.openExternal).toHaveBeenCalledWith("http://example.com/");
  });

  it("hides page actions for an idle preview without removing the Preview menu", async () => {
    setup();
    mocks.idleServerTab = true;
    await using screen = await render(view());

    expect(
      screen.container.querySelector('button[aria-label="Open in system browser"]'),
    ).toBeNull();

    await userEvent.click(page.getByRole("button", { name: "Preview menu" }));
    await expect.element(page.getByRole("menuitem", { name: "Hard reload" })).toBeVisible();
    expect(page.getByRole("menuitem", { name: "Copy URL" }).query()).toBeNull();
    expect(page.getByRole("menuitem", { name: "Open in system browser" }).query()).toBeNull();
  });

  it("reports copy and system-browser failures once and lets the user retry", async () => {
    setup();
    mocks.nativeServerTab = true;
    using write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValueOnce(new DOMException("Clipboard access denied", "NotAllowedError"))
      .mockResolvedValue(undefined);
    await using _screen = await render(<ToastProvider timeout={0}>{view()}</ToastProvider>);

    await userEvent.click(page.getByRole("button", { name: "Preview menu" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Copy URL" }));
    const failedToast = page.getByRole("dialog", { name: "Failed to copy" });
    await expect.element(page.getByText("Failed to copy", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Failed to copy browser URL to the clipboard."))
      .toBeVisible();
    expect(page.getByText("Failed to copy", { exact: true }).elements()).toHaveLength(1);
    await failedToast.getByRole("button", { name: "Dismiss notification" }).click();
    await expect.element(failedToast).not.toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "Preview menu" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Copy URL" }));
    const copiedToast = page.getByRole("dialog", { name: "Copied" });
    await expect.element(page.getByText("Copied", { exact: true })).toBeVisible();
    expect(write).toHaveBeenCalledTimes(2);
    await copiedToast.getByRole("button", { name: "Dismiss notification" }).click();
    await expect.element(copiedToast).not.toBeInTheDocument();

    mocks.openExternal.mockRejectedValueOnce(new Error("Unable to open link."));
    await userEvent.click(page.getByRole("button", { name: "Preview menu" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Open in system browser" }));
    await expect.element(page.getByText("Unable to open link in browser")).toBeVisible();
    await expect.element(page.getByText("Unable to open link.")).toBeVisible();
    expect(page.getByText("Unable to open link in browser").elements()).toHaveLength(1);
  });

  it("keeps page actions usable from the Preview menu on narrow screens", async () => {
    setup();
    mocks.nativeServerTab = true;
    const previous = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
    };
    await page.viewport(390, 740);
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using _screen = await render(<ToastProvider timeout={0}>{view()}</ToastProvider>);

    await userEvent.click(page.getByRole("button", { name: "Preview menu" }));
    const copy = page.getByRole("menuitem", { name: "Copy URL" });
    await expect.element(copy).toBeVisible();
    const rect = copy.element().getBoundingClientRect();
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.right).toBeLessThanOrEqual(390);
    await userEvent.click(copy);
    expect(write).toHaveBeenCalledWith("http://example.com/");
  });
});
