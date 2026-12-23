import { createRef, type ComponentProps } from "react";
import { MoreHorizontalIcon } from "lucide-react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, render } from "../../../test/render";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { PreviewChromeRow } from "./PreviewChromeRow";

type ChromeProps = ComponentProps<typeof PreviewChromeRow>;

function BrowserChrome(overrides: Partial<ChromeProps> = {}) {
  return (
    <PreviewChromeRow
      url="http://example.com/"
      loading={false}
      canGoBack
      canGoForward
      refreshDisabled={false}
      urlInputRef={createRef<HTMLInputElement>()}
      onBack={vi.fn()}
      onForward={vi.fn()}
      onRefresh={vi.fn()}
      onSubmit={vi.fn()}
      onOpenInBrowser={vi.fn()}
      onPictureInPicture={vi.fn()}
      trailingActions={
        <Button variant="ghost" size="icon-xs" aria-label="Preview menu">
          <MoreHorizontalIcon />
        </Button>
      }
      {...overrides}
    />
  );
}

function ProfileBadge() {
  return (
    <span className="inline-flex min-w-0 max-w-28 shrink-0">
      <Badge variant="outline">
        <span className="truncate">Very long profile name</span>
      </Badge>
    </span>
  );
}

describe("mobile browser chrome", () => {
  it.each([320, 390, 1280])("keeps navigation and the address usable at %ipx", async (width) => {
    await page.viewport(width, 740);
    await using screen = await render(<BrowserChrome />, { router: false });
    const form = screen.container.querySelector<HTMLElement>("[data-surface-subheader]")!;
    expect(form.scrollWidth).toBeLessThanOrEqual(form.clientWidth);
    const names = ["Back", "Forward", "Refresh", "Float preview over chat", "Preview menu"];
    for (const name of names) {
      const rect = screen
        .getByRole("button", { name, exact: true })
        .element()
        .getBoundingClientRect();
      expect(rect.width).toBeGreaterThanOrEqual(width < 640 ? 44 : 24);
      expect(rect.height).toBeGreaterThanOrEqual(width < 640 ? 44 : 24);
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.right).toBeLessThanOrEqual(width);
    }
    const address = screen
      .getByRole("textbox", { name: "Search or enter URL", exact: true })
      .element()
      .getBoundingClientRect();
    expect(address.width).toBeGreaterThanOrEqual(width < 640 ? 200 : 48);
  });
});

describe("responsive browser chrome", () => {
  it.each([320, 390])(
    "stacks the address above compact navigation with touch targets at %ipx",
    async (width) => {
      await page.viewport(width, 740);
      await using screen = await render(<BrowserChrome leadingActions={<ProfileBadge />} />, {
        router: false,
      });
      const form = screen.container.querySelector<HTMLElement>("[data-surface-subheader]")!;
      expect(form.scrollWidth).toBeLessThanOrEqual(form.clientWidth);
      const input = screen
        .getByRole("textbox", { name: "Search or enter URL", exact: true })
        .element();
      const inputRect = input.getBoundingClientRect();
      expect(inputRect.width).toBeGreaterThanOrEqual(200);
      expect(inputRect.height).toBeGreaterThanOrEqual(44);
      expect(parseFloat(getComputedStyle(input).fontSize)).toBeGreaterThanOrEqual(16);
      expect(input.getAttribute("inputmode")).toBe("url");
      expect(input.getAttribute("enterkeyhint")).toBe("go");
      const back = screen.getByRole("button", { name: "Back", exact: true }).element();
      expect(inputRect.bottom).toBeLessThanOrEqual(back.getBoundingClientRect().top);
      const badge = screen.container.querySelector<HTMLElement>("[data-slot='badge']")!;
      const badgeRect = badge.getBoundingClientRect();
      expect(badgeRect.top).toBeGreaterThanOrEqual(inputRect.bottom);
      expect(badgeRect.right).toBeLessThanOrEqual(width);
      const go = screen.getByRole("button", { name: "Open", exact: true }).element();
      const goRect = go.getBoundingClientRect();
      expect(goRect.width).toBeGreaterThanOrEqual(44);
      expect(goRect.height).toBeGreaterThanOrEqual(44);
      expect(goRect.right).toBeLessThanOrEqual(width);
      expect(
        screen.getByRole("button", { name: "Open in system browser", exact: true }).query(),
      ).toBeNull();
    },
  );

  it.each([260, 320])(
    "keeps a wide address row in a %ipx narrow desktop container with a profile badge",
    async (width) => {
      await page.viewport(1280, 740);
      const host = document.createElement("div");
      host.style.width = `${width}px`;
      await using screen = await render(<BrowserChrome leadingActions={<ProfileBadge />} />, {
        container: host,
        router: false,
      });
      const form = screen.container.querySelector<HTMLElement>("[data-surface-subheader]")!;
      expect(form.scrollWidth).toBeLessThanOrEqual(form.clientWidth);
      const input = screen
        .getByRole("textbox", { name: "Search or enter URL", exact: true })
        .element();
      const inputRect = input.getBoundingClientRect();
      expect(inputRect.width).toBeGreaterThanOrEqual(width - 64);
      const back = screen.getByRole("button", { name: "Back", exact: true }).element();
      expect(inputRect.bottom).toBeLessThanOrEqual(back.getBoundingClientRect().top);
      const badge = screen.container.querySelector<HTMLElement>("[data-slot='badge']")!;
      const badgeRect = badge.getBoundingClientRect();
      expect(badgeRect.top).toBeGreaterThanOrEqual(inputRect.bottom);
      expect(badgeRect.right).toBeLessThanOrEqual(form.getBoundingClientRect().right);
      expect(badgeRect.width).toBeLessThanOrEqual(112.5);
      expect(
        screen.getByRole("button", { name: "Open in system browser", exact: true }).query(),
      ).toBeNull();
      expect(screen.getByRole("button", { name: "Open", exact: true }).query()).toBeNull();
    },
  );

  it("keeps compact single-row chrome when roomy", async () => {
    await page.viewport(1280, 740);
    await using screen = await render(<BrowserChrome />, { router: false });
    const form = screen.container.querySelector<HTMLElement>("[data-surface-subheader]")!;
    expect(form.getBoundingClientRect().height).toBeLessThanOrEqual(44);
    const inputRect = screen
      .getByRole("textbox", { name: "Search or enter URL", exact: true })
      .element()
      .getBoundingClientRect();
    const backRect = screen
      .getByRole("button", { name: "Back", exact: true })
      .element()
      .getBoundingClientRect();
    expect(inputRect.top).toBeLessThan(backRect.bottom);
    expect(backRect.top).toBeLessThan(inputRect.bottom);
    const external = screen
      .getByRole("button", { name: "Open in system browser", exact: true })
      .element()
      .getBoundingClientRect();
    expect(external.right).toBeLessThanOrEqual(1280);
  });
});

describe("address input behavior", () => {
  it("submits once, ignores Enter while composing, and preserves Escape", async () => {
    const onSubmit = vi.fn();
    await page.viewport(1280, 740);
    await using screen = await render(<BrowserChrome onSubmit={onSubmit} />, { router: false });
    const input = screen.getByRole("textbox", { name: "Search or enter URL", exact: true });
    await userEvent.click(input);
    await userEvent.fill(input, "  example.com/path  ");
    await userEvent.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith("example.com/path");
    await expect.element(input).not.toHaveFocus();

    onSubmit.mockClear();
    await userEvent.click(input);
    await userEvent.fill(input, "example.com/repeat");
    const repeat = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      repeat: true,
    });
    await act(() => input.element().dispatchEvent(repeat));
    expect(repeat.defaultPrevented).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenLastCalledWith("example.com/repeat");

    onSubmit.mockClear();
    await userEvent.click(input);
    await userEvent.fill(input, "example.com/reset");
    await userEvent.keyboard("{Escape}");
    expect(onSubmit).not.toHaveBeenCalled();
    await expect.element(input).not.toHaveFocus();
    await expect.element(input).toHaveValue("http://example.com/");
  });

  it("does not navigate on Enter during IME composition", async () => {
    const onSubmit = vi.fn();
    await page.viewport(390, 740);
    await using screen = await render(<BrowserChrome onSubmit={onSubmit} />, { router: false });
    const input = screen.getByRole("textbox", { name: "Search or enter URL", exact: true });
    await userEvent.click(input);
    await userEvent.fill(input, "example.com/計画");
    const element = input.element();
    for (const init of [
      { isComposing: true, keyCode: 13 },
      { isComposing: false, keyCode: 229 },
    ]) {
      const event = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
        ...init,
      });
      await act(() => element.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
    }
    await act(() =>
      element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })),
    );
    const composingEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    await act(() => element.dispatchEvent(composingEnter));
    expect(composingEnter.defaultPrevented).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
    await act(() =>
      element.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "計画" }),
      ),
    );
    await userEvent.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith("example.com/計画");
  });

  it("submits once from the mobile Go control", async () => {
    const onSubmit = vi.fn();
    await page.viewport(390, 740);
    await using screen = await render(<BrowserChrome onSubmit={onSubmit} />, { router: false });
    const input = screen.getByRole("textbox", { name: "Search or enter URL", exact: true });
    await userEvent.fill(input, "example.com/search");
    await userEvent.click(screen.getByRole("button", { name: "Open", exact: true }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith("example.com/search");
    await expect.element(input).not.toHaveFocus();
  });

  it("keeps reload as the refresh action while loading", async () => {
    const onRefresh = vi.fn();
    await page.viewport(1280, 740);
    await using screen = await render(<BrowserChrome loading onRefresh={onRefresh} />, {
      router: false,
    });
    const refresh = screen.getByRole("button", { name: "Refresh", exact: true });
    await userEvent.click(refresh);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(screen.container.querySelector("[data-loading='true']")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Stop", exact: true }).query()).toBeNull();
  });
});
