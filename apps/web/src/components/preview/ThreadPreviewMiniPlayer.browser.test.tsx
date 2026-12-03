import {
  EnvironmentId,
  FILL_PREVIEW_VIEWPORT,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useImperativeHandle } from "react";
import { page } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { ChatCanvasContext } from "../chat/ChatCanvasContext";
import { ComposerCommandMenuLayer } from "../chat/ComposerCommandMenuLayer";
import { resolveChatCanvasLayout } from "../chat/chatCanvasLayout";
import {
  browserMiniPlayerSource,
  previewMiniPlayerSourceKey,
  usePreviewMiniPlayerStore,
} from "~/previewMiniPlayerStore";
import { ThreadPreviewMiniPlayer } from "./ThreadPreviewMiniPlayer";

vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentHttpBaseUrl: () => "http://preview.test",
}));
const browser = vi.hoisted(() => ({ failed: false, reload: vi.fn() }));
vi.mock(import("~/previewStateStore"), async (original) => ({
  ...(await original()),
  useThreadPreviewState: (() => ({
    serverEpoch: null,
    sessions: {
      "tab-1": {
        runtime: "server",
        navStatus: browser.failed
          ? {
              _tag: "LoadFailed",
              code: -102,
              description: "ERR_CONNECTION_REFUSED",
              url: "http://example.com/",
            }
          : { _tag: "Success", url: "http://example.com/" },
        viewport: FILL_PREVIEW_VIEWPORT,
        zoomFactor: 1,
      },
    },
  })) as never,
}));
vi.mock(import("~/browser/ServerBrowserSurface"), () => ({
  ServerBrowserSurface: ({ visible, ref, className }) => {
    useImperativeHandle(ref, () => ({
      reload: browser.reload,
      navigate: vi.fn(),
      history: vi.fn(),
      viewport: vi.fn(),
      canvas: () => null,
      capture: vi.fn(),
    }));
    return <div className={className} data-testid={visible ? "Server browser" : "Disconnected"} />;
  },
}));
vi.mock(import("~/browser/serverPictureInPicture"), () => ({
  useServerPictureInPictureKey: () => null,
  serverPictureInPictureKey: () => "inactive",
  supportsServerPictureInPicture: () => false,
  openServerPictureInPicture: vi.fn(),
  closeServerPictureInPicture: vi.fn(),
}));

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
};
const container = { width: 390, height: 844 };
const miniPlayer = {
  source: browserMiniPlayerSource("tab-1"),
  position: null,
  width: 320,
  lastInteraction: "drag" as const,
};
const preview = {
  key: previewMiniPlayerSourceKey(miniPlayer.source),
  width: miniPlayer.width,
  position: miniPlayer.position,
  source: { width: 1280, height: 720 },
  lastInteraction: miniPlayer.lastInteraction,
};

function Player() {
  return (
    <ChatCanvasContext
      value={{
        container,
        lane: { padding: 16, minChatWidth: 280 },
        layout: resolveChatCanvasLayout({ container, preview, padding: 16, minChatWidth: 280 }),
        previewKey: preview.key,
        registerTimeline: () => {},
        measureDetailsCard: () => {},
        detailsCardTopInset: 0,
        preferredDetailsCard: null,
        detailsCardPlacement: null,
      }}
    >
      <ThreadPreviewMiniPlayer threadRef={threadRef} miniPlayer={miniPlayer} />
    </ChatCanvasContext>
  );
}

it("keeps composer suggestions clickable over a floating browser preview", async () => {
  await page.viewport(390, 844);
  const composer = document.createElement("div");
  composer.style.cssText =
    "position:fixed;left:0;right:0;bottom:0;height:80px;--chat-composer-drawer-inset:0";
  document.body.append(composer);
  try {
    await using screen = await render(
      <>
        <Player />
        <ComposerCommandMenuLayer anchor={composer}>
          <button type="button" className="h-[600px]">
            Insert file
          </button>
        </ComposerCommandMenuLayer>
      </>,
      { router: false },
    );
    const player = screen.container.querySelector<HTMLElement>("[data-preview-mini-player]");
    if (!player) throw new Error("Expected floating browser preview");
    const target = page.getByRole("button", { name: "Insert file" }).element();
    const playerBox = player.getBoundingClientRect();
    const targetBox = target.getBoundingClientRect();
    const x =
      (Math.max(playerBox.left, targetBox.left) + Math.min(playerBox.right, targetBox.right)) / 2;
    const y =
      (Math.max(playerBox.top, targetBox.top) + Math.min(playerBox.bottom, targetBox.bottom)) / 2;
    expect(x).toBeLessThan(Math.min(playerBox.right, targetBox.right));
    expect(y).toBeLessThan(Math.min(playerBox.bottom, targetBox.bottom));
    expect(target.contains(document.elementFromPoint(x, y))).toBe(true);
  } finally {
    composer.remove();
  }
});

describe("mobile floating browser preview", () => {
  it("renders the load failure over the floating browser surface", async () => {
    browser.failed = true;
    try {
      await using _screen = await render(<Player />, { router: false });
      await expect
        .element(page.getByRole("heading", { name: "This site can’t be reached" }))
        .toBeVisible();
      await expect.element(page.getByTestId("Server browser")).not.toBeVisible();
      await page.getByRole("button", { name: "Reload" }).click();
      expect(browser.reload).toHaveBeenCalledOnce();
    } finally {
      browser.failed = false;
    }
  });
  it("keeps preview actions visible and touch-sized", async () => {
    await page.viewport(390, 844);
    usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
    await using _screen = await render(<Player />, { router: false });
    const actions = page.getByRole("group", { name: "Browser preview actions", exact: true });
    expect(getComputedStyle(actions.element()).opacity).toBe("1");
    for (const name of ["Open preview in panel", "Close floating preview"]) {
      const rect = page
        .getByRole("button", { name, exact: true })
        .element()
        .getBoundingClientRect();
      expect(rect.width).toBeGreaterThanOrEqual(44);
      expect(rect.height).toBeGreaterThanOrEqual(44);
    }
    await page.getByRole("button", { name: "Close floating preview", exact: true }).click();
    expect(usePreviewMiniPlayerStore.getState().byThreadKey).toEqual({});
  });
});
