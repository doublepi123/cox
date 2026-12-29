import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

vi.mock(import("~/assets/longLivedAssetUrls"), () => ({
  useLongLivedAssetUrl: () => ({
    _tag: "Success",
    url: "about:blank",
    expiresAt: Date.now() + 60 * 60_000,
  }),
}));
vi.mock(import("~/assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrlRefresh: () => async () => "about:blank",
}));

import { HtmlRenderFrame } from "./HtmlRenderFrame";

describe("HtmlRenderFrame", () => {
  it("reloads the document on demand without changing its sandbox permissions", async () => {
    await using screen = await render(
      <HtmlRenderFrame
        environmentId={EnvironmentId.make("environment")}
        htmlRender={{ attachmentId: "attachment", title: "Report", height: 200 }}
        threadRef={undefined}
      />,
    );
    const first = screen.getByTitle("Report").element();
    await userEvent.click(screen.getByRole("button", { name: "Reload" }));
    await expect.poll(() => first.isConnected).toBe(false);
    await expect
      .element(screen.getByTitle("Report"))
      .toHaveAttribute("sandbox", "allow-scripts allow-forms");
  });

  it("accepts selections only from the active preview and closes after a successful action", async () => {
    const onCite = vi.fn(() => true);
    const onAskInSideChat = vi.fn(() => true).mockReturnValueOnce(false);
    await using screen = await render(
      <HtmlRenderFrame
        environmentId={EnvironmentId.make("environment")}
        htmlRender={{ attachmentId: "attachment", title: "Report", height: 200 }}
        threadRef={undefined}
        onCite={onCite}
        onAskInSideChat={onAskInSideChat}
      />,
    );
    const inline = screen.getByTitle("Report").element() as HTMLIFrameElement;
    expect(inline.sandbox.value).toBe("allow-scripts allow-forms");
    expect(new URL(inline.src).searchParams.has("t3-selection")).toBe(true);
    const select = (source: Window | null, text: string, left = 12) => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source,
          data: {
            jsonrpc: "2.0",
            method: "t3/notifications/selection",
            params: { text, left, top: 60, bottom: 80 },
          },
        }),
      );
    };
    inline.focus();
    select(inline.contentWindow, "x".repeat(8001));
    await expect
      .element(page.getByRole("button", { name: "Selection is too long to cite" }))
      .toBeDisabled();
    select(inline.contentWindow, "Net profit");
    select(window, "foreign");
    select(inline.contentWindow, "invalid", NaN);
    select(inline.contentWindow, "x".repeat(8002));
    await page.getByRole("button", { name: "Cite selection in composer" }).click();
    expect(onCite).toHaveBeenCalledExactlyOnceWith("Net profit");
    await expect.element(page.getByRole("toolbar")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Open full screen" }).click();
    const dialog = page.getByRole("dialog");
    const expanded = dialog.getByTitle("Report");
    await expect.element(expanded).toHaveFocus();
    const frame = expanded.element() as HTMLIFrameElement;
    expect(new URL(frame.src).searchParams.has("t3-selection")).toBe(true);
    expect(new URL(frame.src).searchParams.has("t3-fullscreen")).toBe(true);
    select(frame.contentWindow, "Gross margin");
    const ask = dialog.getByRole("button", { name: "Ask in side chat" });
    await ask.click();
    expect(onAskInSideChat).toHaveBeenCalledExactlyOnceWith("Gross margin");
    await ask.click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(onAskInSideChat).toHaveBeenCalledTimes(2);
  });

  it("reports leaving full screen when it unmounts while expanded", async () => {
    const onFullscreenChange = vi.fn();
    await using screen = await render(
      <HtmlRenderFrame
        environmentId={EnvironmentId.make("environment")}
        htmlRender={{ attachmentId: "attachment", title: "Report", height: 200 }}
        threadRef={undefined}
        onFullscreenChange={onFullscreenChange}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));
    await expect.element(screen.getByRole("dialog")).toBeVisible();
    expect(onFullscreenChange).toHaveBeenLastCalledWith(true);

    await screen.unmount();
    expect(onFullscreenChange).toHaveBeenLastCalledWith(false);
  });
});
