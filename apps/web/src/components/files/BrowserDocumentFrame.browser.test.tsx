import {
  FILE_PREVIEW_SCROLL_SCRIPT,
  HTML_RENDER_ESCAPE_SCRIPT,
  injectHtmlRenderBootstrap,
  readFilePreviewScroll,
} from "@t3tools/shared/htmlRender";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

import { HtmlRenderDialog } from "../chat/HtmlRenderDialog";
import { BrowserDocumentFrame, HtmlRenderDocument } from "./BrowserDocumentFrame";

const links = vi.hoisted(() => ({
  openLink: vi.fn(async () => undefined),
  openChangeRequestLink: vi.fn(() => false),
  openIssueLink: vi.fn(() => true),
}));
vi.mock("~/browser/useOpenLink", () => ({ useOpenLink: () => links.openLink }));
vi.mock("~/lib/openPullRequestLink", () => ({
  useOpenChangeRequestLink: () => links.openChangeRequestLink,
}));
vi.mock("~/lib/openIssueLink", () => ({ useOpenIssueLink: () => links.openIssueLink }));
vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+shift+]", command: "thread.next" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});

const sizeChanged = (height: number) => ({
  jsonrpc: "2.0",
  method: "ui/notifications/size-changed",
  params: { height },
});

describe("HtmlRenderDocument", () => {
  it("focuses the fullscreen document and closes on an unhandled Escape", async () => {
    const reported = vi.fn();
    const listener = new AbortController();
    using _listener = { [Symbol.dispose]: () => listener.abort() };
    window.addEventListener("message", (event) => reported(event.data), {
      signal: listener.signal,
    });
    const html =
      injectHtmlRenderBootstrap(`<!doctype html><html><body><script>
      parent.postMessage("Preview loaded", "*");
      document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || document.body.dataset.escaped) return;
        event.preventDefault();
        document.body.dataset.escaped = "true";
        parent.postMessage("Preview handled Escape", "*");
      });
    </script></body></html>`) + HTML_RENDER_ESCAPE_SCRIPT;
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const onClose = vi.fn();
    await using _screen = await render(
      <HtmlRenderDialog src={src} title="Report" onClose={onClose} />,
    );

    const frame = page.getByRole("dialog").getByTitle("Report");
    await vi.waitFor(() => expect(reported).toHaveBeenCalledWith("Preview loaded"));
    await expect.element(frame).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(reported).toHaveBeenCalledWith("Preview handled Escape"));
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it("reports the rounded-up height at each frame width and ignores other windows", async () => {
    using pageUrl = (() => {
      const page = injectHtmlRenderBootstrap(
        '<!doctype html><html style="width:250px;height:600.4px"><body></body></html>',
      );
      const url = URL.createObjectURL(new Blob([page], { type: "text/html" }));
      return { url, [Symbol.dispose]: () => URL.revokeObjectURL(url) };
    })();
    const onContentHeight = vi.fn();
    await using screen = await render(
      <HtmlRenderDocument src={pageUrl.url} title="Report" onContentHeight={onContentHeight} />,
    );

    const frame = screen.getByTitle("Report").element() as HTMLIFrameElement;
    await vi.waitFor(() =>
      expect(onContentHeight).toHaveBeenCalledWith(601, { width: frame.clientWidth, height: 601 }),
    );

    const nextWidth = frame.clientWidth + 100;
    frame.style.width = `${nextWidth}px`;
    await vi.waitFor(() =>
      expect(onContentHeight).toHaveBeenCalledWith(601, { width: nextWidth, height: 601 }),
    );

    // Listeners run in registration order, so once this one sees the message the frame's has too.
    const delivered = new Promise<void>((resolve) =>
      window.addEventListener("message", () => resolve(), { once: true }),
    );
    window.postMessage(sizeChanged(999), "*");
    await delivered;
    expect(onContentHeight).toHaveBeenCalledTimes(2);
  });

  it("cancels a clicked thread link so the frame does not navigate away from the report", async () => {
    const html = injectHtmlRenderBootstrap(`<!doctype html><html><body>
      <a href="t3-thread://v2/environment/thread">Open owner</a>
      <script>
        document.addEventListener("click", (event) => {
          parent.postMessage({ linkClick: true, cancelled: event.defaultPrevented }, "*");
        });
      </script>
    </body></html>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const reported = vi.fn();
    const listener = new AbortController();
    using _listener = { [Symbol.dispose]: () => listener.abort() };
    window.addEventListener(
      "message",
      (event) => {
        if (event.data?.linkClick) reported(event.data.cancelled);
      },
      { signal: listener.signal },
    );
    await using screen = await render(<HtmlRenderDocument src={src} title="Report" />);

    await page.frameLocator(screen.getByTitle("Report")).getByRole("link").click();

    await vi.waitFor(() => expect(reported).toHaveBeenCalled());
    expect(reported).toHaveBeenCalledWith(true);
  });

  it("forwards Ctrl+Shift+] typed as } on a Japanese keyboard", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const html = injectHtmlRenderBootstrap(`<!doctype html><html><body><p>Loading</p><script>
      addEventListener("message", (event) => {
        if (event.data?.params?.shortcuts) document.querySelector("p").textContent = "Ready";
      });
    </script></body></html>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const forwarded = vi.fn();
    await using screen = await render(<HtmlRenderDocument src={src} title="Keys" />);
    const frame = screen.getByTitle("Keys");
    (frame.element() as HTMLIFrameElement).addEventListener("keydown", (event) =>
      forwarded(event.key),
    );

    await page.frameLocator(frame).getByText("Ready").click();
    // JIS types "}" on the Backslash key with Shift; ctrl (2) + shift (8).
    for (const type of ["rawKeyDown", "keyUp"] as const) {
      await cdp().send("Input.dispatchKeyEvent", {
        type,
        modifiers: 10,
        key: "}",
        code: "Backslash",
        windowsVirtualKeyCode: 221,
      });
    }

    await vi.waitFor(() => expect(forwarded).toHaveBeenCalledWith("}"));
  });

  it("opens the visible image beneath opacity-zero stacked images", async () => {
    const swatch = (color: string) =>
      `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="${color}"/></svg>`)}`;
    const html = injectHtmlRenderBootstrap(`<!doctype html><html><head><style>
      .stage { position: relative; width: 80px; height: 80px; }
      .stage > img, .stage > div { position: absolute; inset: 0; width: 80px; height: 80px; }
      .slide { opacity: 0; }
      .slide.on { opacity: 1; }
      .slide img { width: 80px; height: 80px; }
    </style></head><body>
      <div id="wrapped" class="stage">
        <div class="slide on"><img alt="Riviera" src="${swatch("#1b7a8c")}"></div>
        <div class="slide"><img alt="Hidden" src="${swatch("#333333")}"></div>
      </div>
      <div id="mutating" class="stage">
        <img alt="Underneath" src="${swatch("#2d6a4f")}">
        <img id="fader" alt="Top" src="${swatch("#d97706")}">
      </div>
      <script>
        document.getElementById("fader").addEventListener("click", (event) => {
          event.currentTarget.style.opacity = "0";
        });
      </script>
    </body></html>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    await using screen = await render(
      <HtmlRenderDocument src={src} title="Gallery" className="h-72 w-60" />,
    );

    const frame = page.frameLocator(screen.getByTitle("Gallery"));
    await frame.getByAltText("Hidden").click();
    await expect
      .element(page.getByRole("dialog").getByRole("img", { name: "Riviera" }))
      .toBeVisible();
    await page.getByRole("button", { name: "Close image preview" }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await frame.getByAltText("Top").click();
    await expect.element(page.getByRole("dialog").getByRole("img", { name: "Top" })).toBeVisible();
  });

  it("leaves images the page zooms in place to the page", async () => {
    const swatch = (color: string) =>
      `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="${color}"/></svg>`)}`;
    const html = injectHtmlRenderBootstrap(`<!doctype html><html><head><style>
      img { display: block; width: 40px; height: 40px; }
      #eased { transition: transform 1s 200ms; }
      #eased.zoomed { transform: scale(2); }
      #faded { transition: filter 1s; }
      #faded.selected { filter: brightness(0.5); }
    </style></head><body>
      <img id="resized" alt="Resized" src="${swatch("#1b7a8c")}">
      <img id="eased" alt="Eased" src="${swatch("#d97706")}">
      <img id="faded" alt="Faded" src="${swatch("#2d6a4f")}">
      <script>
        document.getElementById("resized").addEventListener("click", (event) => {
          event.currentTarget.style.width = "80px";
          parent.postMessage("zoomed resized", "*");
        });
        document.getElementById("eased").addEventListener("click", (event) => {
          event.currentTarget.classList.add("zoomed");
          parent.postMessage("zoomed eased", "*");
        });
        document.getElementById("faded").addEventListener("click", (event) => {
          event.currentTarget.classList.add("selected");
        });
      </script>
    </body></html>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const reported = vi.fn();
    const listener = new AbortController();
    using _listener = { [Symbol.dispose]: () => listener.abort() };
    window.addEventListener("message", (event) => reported(event.data), {
      signal: listener.signal,
    });
    await using screen = await render(
      <HtmlRenderDocument src={src} title="Zoom" className="h-72 w-60" />,
    );

    const frame = page.frameLocator(screen.getByTitle("Zoom"));
    await frame.getByAltText("Resized").click();
    await vi.waitFor(() => expect(reported).toHaveBeenCalledWith("zoomed resized"));
    await frame.getByAltText("Eased").click();
    await vi.waitFor(() => expect(reported).toHaveBeenCalledWith("zoomed eased"));
    await frame.getByAltText("Faded").click();
    await expect
      .element(page.getByRole("dialog").getByRole("img", { name: "Faded" }))
      .toBeVisible();
  });
});

it("keeps the first and last selected card rings inside the fitted renderer frame", async () => {
  const html = injectHtmlRenderBootstrap(`<!doctype html><html><head><style>
    main { display: grid; gap: 12px; }
    button { box-sizing: border-box; width: 100%; height: 72px; border: 0; }
    button[aria-pressed="true"] { outline: 3px solid blue; outline-offset: 2px; }
  </style></head><body><main>
    <button id="first" aria-pressed="false">Meadow</button>
    <button id="middle" aria-pressed="false">Harbor</button>
    <button id="last" aria-pressed="false">Orchid</button>
  </main><script>
    document.querySelectorAll("button").forEach(function(button) {
      button.addEventListener("click", function() {
        document.querySelectorAll("button").forEach(function(card) {
          card.setAttribute("aria-pressed", String(card === button));
        });
      });
    });
    window.addEventListener("message", function(event) {
      if (event.source !== window.parent || event.data.type !== "select-card") return;
      var button = document.getElementById(event.data.id);
      button.click();
      var rect = button.getBoundingClientRect();
      var style = getComputedStyle(button);
      var ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      window.parent.postMessage({
        type: "selected-card-bounds",
        id: button.id,
        selected: button.getAttribute("aria-pressed") === "true",
        ring: ring,
        left: rect.left - ring,
        right: rect.right + ring,
        top: rect.top - ring,
        bottom: rect.bottom + ring,
        pageHeight: document.documentElement.getBoundingClientRect().height,
        viewportHeight: window.innerHeight,
        viewportWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth
      }, "*");
    });
  </script></body></html>`);
  const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
  const container = document.createElement("div");
  container.style.width = "728px";
  const reports = new Map<
    string,
    {
      selected: boolean;
      ring: number;
      left: number;
      right: number;
      top: number;
      bottom: number;
      pageHeight: number;
      viewportHeight: number;
      viewportWidth: number;
      scrollWidth: number;
    }
  >();
  const messages = new AbortController();
  using _messages = { [Symbol.dispose]: () => messages.abort() };
  window.addEventListener(
    "message",
    (event) => {
      const frame = container.querySelector("iframe");
      if (event.source === frame?.contentWindow && event.data?.type === "selected-card-bounds") {
        reports.set(event.data.id, event.data);
      }
    },
    { signal: messages.signal },
  );
  const contentHeight = vi.fn((height: number) => {
    container.style.setProperty("--content-height", `${height}px`);
  });
  await using screen = await render(
    <>
      <style>{`iframe[title="Edge cards"] {
        display: block; width: 100%; height: var(--content-height, 120px); border: 0;
      }`}</style>
      <HtmlRenderDocument src={src} title="Edge cards" onContentHeight={contentHeight} />
    </>,
    { container },
  );

  await vi.waitFor(() => expect(contentHeight).toHaveBeenCalled());
  const frame = screen.getByTitle("Edge cards").element() as HTMLIFrameElement;
  await vi.waitFor(() => {
    expect(frame.getBoundingClientRect().height).toBe(contentHeight.mock.lastCall?.[0]);
  });

  for (const id of ["first", "last"]) {
    frame.contentWindow?.postMessage({ type: "select-card", id }, "*");
    await vi.waitFor(() => expect(reports.get(id)?.selected).toBe(true));
    const bounds = reports.get(id)!;
    expect(bounds.ring).toBe(5);
    expect(bounds.viewportWidth).toBe(728);
    expect(bounds.pageHeight).toBe(contentHeight.mock.lastCall?.[0]);
    expect(bounds.viewportHeight).toBe(bounds.pageHeight);
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.top).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeLessThanOrEqual(bounds.viewportWidth);
    expect(bounds.bottom).toBeLessThanOrEqual(bounds.viewportHeight);
    expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.viewportWidth);
  }
});
