import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const longLived = vi.hoisted((): { state: import("~/assets/assetUrls").AssetUrlState } => ({
  state: { _tag: "Success", url: "about:blank", expiresAt: Number.MAX_SAFE_INTEGER },
}));
vi.mock(import("~/assets/longLivedAssetUrls"), () => ({
  useLongLivedAssetUrl: () => longLived.state,
}));
vi.mock(import("~/assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrlRefresh: () => async () => "about:blank",
}));

import { HtmlRenderFrame } from "./HtmlRenderFrame";

describe("HtmlRenderFrame", () => {
  it("downloads the rendered HTML without navigating the chat", async () => {
    await using screen = await render(
      <HtmlRenderFrame
        environmentId={EnvironmentId.make("environment")}
        htmlRender={{ attachmentId: "attachment", title: "Report", height: 200 }}
        threadRef={undefined}
      />,
    );
    const href = location.href;
    const fetchOriginal = window.fetch;
    using _fetch = vi
      .spyOn(window, "fetch")
      .mockImplementation((url, init) =>
        url === "about:blank"
          ? Promise.resolve(
              new Response("<p>Report</p>", { headers: { "Content-Type": "text/html" } }),
            )
          : fetchOriginal(url, init),
      );
    const names: string[] = [];
    using _click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    await userEvent.click(screen.getByRole("button", { name: "Download" }));
    await expect.poll(() => names).toEqual(["Report.html"]);
    expect(location.href).toBe(href);
  });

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

  it("shows retry and download actions when the page cannot be loaded", async () => {
    const restore = longLived.state;
    longLived.state = { _tag: "Failure" };
    const names: string[] = [];
    using _click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    const html = new Blob(["<p>Report</p>"], { type: "text/html" });
    using _fetch = vi
      .spyOn(window, "fetch")
      .mockImplementation((url) =>
        url === "about:blank"
          ? Promise.resolve(new Response(html))
          : Promise.reject(new Error("offline")),
      );
    try {
      await using screen = await render(
        <HtmlRenderFrame
          environmentId={EnvironmentId.make("environment")}
          htmlRender={{ attachmentId: "attachment", title: "Report", height: 200 }}
          threadRef={undefined}
        />,
      );

      await expect.element(screen.getByRole("alert")).toBeInTheDocument();
      await expect.element(screen.getByText("Unable to load Report")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Download" }));
      await expect.poll(() => names).toEqual(["Report.html"]);
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));
      await expect.element(screen.getByTitle("Report")).toBeInTheDocument();
    } finally {
      longLived.state = restore;
    }
  });
});
