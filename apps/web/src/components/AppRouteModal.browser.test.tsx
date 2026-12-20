import { redirect, useLocation } from "@tanstack/react-router";
import { Dialog } from "@base-ui/react/dialog";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../test/render";
import { useCommitOnBlur } from "../hooks/useCommitOnBlur";
import { startWorkspaceFocus, workspaceAreaProps } from "../lib/workspaceFocus";
import { AppRouteModal } from "./AppRouteModal";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";

function CommitOnBlurField({ onCommit }: { onCommit: (next: string) => void }) {
  return <input aria-label="Instructions" {...useCommitOnBlur("", onCommit)} />;
}

describe("AppRouteModal", () => {
  it("commits a focused field when Esc closes it", async () => {
    const onCommit = vi.fn();
    await using _screen = await render(
      <AppRouteModal label="Settings">
        <CommitOnBlurField onCommit={onCommit} />
      </AppRouteModal>,
      { router: "/settings/general" },
    );

    await page.getByRole("textbox", { name: "Instructions" }).fill("Keep titles short");
    await userEvent.keyboard("{Escape}");

    expect(onCommit).toHaveBeenCalledWith("Keep titles short");
  });
  // regression: #42075. Navigation: Back (mod+[) leaves the Settings route without closing the dialog.
  it("commits a focused field when the route goes back", async () => {
    const onCommit = vi.fn();
    function SettingsRoute() {
      const pathname = useLocation({ select: (location) => location.pathname });
      return pathname.startsWith("/settings") ? (
        <AppRouteModal label="Settings">
          <CommitOnBlurField onCommit={onCommit} />
        </AppRouteModal>
      ) : null;
    }
    await using screen = await render(<SettingsRoute />, { router: "/" });
    // The app redirects /settings, and the router skips onBeforeNavigate after a redirect.
    screen.router!.routeTree.update({
      beforeLoad: ({ location }: { location: { pathname: string } }) => {
        if (location.pathname === "/settings") throw redirect({ to: "/settings/general" });
      },
    });
    await screen.router!.navigate({ to: "/settings" });

    await page.getByRole("textbox", { name: "Instructions" }).fill("Keep titles short");
    screen.router!.history.back();

    await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
    expect(onCommit).toHaveBeenCalledWith("Keep titles short");
  });

  it("closes a page menu when the route modal opens", async () => {
    const pageMenu = (
      <Menu>
        <MenuTrigger>Branch</MenuTrigger>
        <MenuPopup>
          <MenuItem>main</MenuItem>
        </MenuPopup>
      </Menu>
    );
    await using screen = await render(pageMenu, { router: "/" });
    await userEvent.click(page.getByRole("button", { name: "Branch" }));
    await expect.element(page.getByRole("menu")).toBeVisible();

    await screen.rerender(
      <>
        {pageMenu}
        <AppRouteModal label="Usage">
          <p>Usage</p>
        </AppRouteModal>
      </>,
    );

    await expect.element(page.getByRole("dialog", { name: "Usage" })).toHaveFocus();
    await expect.poll(() => document.querySelector('[data-slot="menu-popup"]')).toBeNull();
  });

  it.each([false, true])(
    "restores focus when Usage closes (picker open: %s)",
    async (pickerOpen) => {
      function Fixture() {
        const [modal, setModal] = useState(false);
        const actionsRef = useRef<Dialog.Root.Actions>(null);
        return (
          <main {...workspaceAreaProps("composer", 0)}>
            <button type="button">Compose</button>
            <Menu>
              <MenuTrigger>Branch picker</MenuTrigger>
              <MenuPopup>
                <MenuItem>main</MenuItem>
              </MenuPopup>
            </Menu>
            <div
              onKeyDown={(event) => {
                if (!event.ctrlKey || event.key !== "u") return;
                event.preventDefault();
                if (modal) actionsRef.current?.close();
                else setModal(true);
              }}
            >
              <button type="button" onClick={() => setModal(true)}>
                Open Usage
              </button>
              {modal ? (
                <AppRouteModal label="Usage" actionsRef={actionsRef}>
                  <p>Usage</p>
                </AppRouteModal>
              ) : null}
            </div>
          </main>
        );
      }
      await using screen = await render(<Fixture />, { router: "/" });
      using _workspaceFocus = { [Symbol.dispose]: startWorkspaceFocus(screen.router!) };
      const opener = page.getByRole("button", { name: "Open Usage" });
      if (pickerOpen) {
        await page.getByRole("button", { name: "Branch picker" }).click();
        await expect.element(page.getByRole("menu")).toBeVisible();
        (page.getByRole("menuitem", { name: "main" }).element() as HTMLElement).focus();
        const focus = document.activeElement;
        await act(() => {
          if (!(focus instanceof HTMLElement)) throw new Error("Expected a picker item");
          (opener.element() as HTMLElement).click();
        });
      } else await opener.click();
      await expect.element(page.getByRole("dialog", { name: "Usage" })).toHaveFocus();
      await userEvent.keyboard("{Control>}u{/Control}");
      await expect.element(page.getByRole("dialog", { name: "Usage" })).not.toBeInTheDocument();
      await expect
        .element(pickerOpen ? page.getByRole("button", { name: "Compose" }) : opener)
        .toHaveFocus();
    },
  );

  it("stays open when a held Esc repeats after closing a nested menu", async () => {
    await using _screen = await render(
      <AppRouteModal label="Usage">
        <Menu>
          <MenuTrigger>All providers</MenuTrigger>
          <MenuPopup>
            <MenuItem>Claude</MenuItem>
          </MenuPopup>
        </Menu>
      </AppRouteModal>,
      { router: "/usage" },
    );
    const usage = page.getByRole("dialog", { name: "Usage" });
    const trigger = page.getByRole("button", { name: "All providers" });
    await expect.element(usage).toHaveFocus();

    (trigger.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("menu")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    await expect.element(trigger).toHaveFocus();
    await expect.element(usage).toHaveAttribute("data-open");

    await act(() =>
      trigger.element().dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await expect.element(usage).toHaveAttribute("data-open");

    await userEvent.keyboard("{Escape}");
    await expect.element(usage).not.toBeInTheDocument();
  });

  it("stays open when an IME cancels composition with Escape", async () => {
    await using _screen = await render(
      <AppRouteModal label="Settings">
        <CommitOnBlurField onCommit={() => undefined} />
      </AppRouteModal>,
      { router: "/settings/general" },
    );
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect.element(settings).toBeVisible();
    const input = page.getByRole("textbox", { name: "Instructions" }).element();
    await act(() => {
      const event = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, "keyCode", { value: 229 });
      input.dispatchEvent(event);
    });
    await expect.element(settings).toBeVisible();
  });

  // regression: #45028. A press that starts on the backdrop and is released inside the window
  // gets its click dispatched on the viewport, their nearest common ancestor.
  it("stays open when a press on the backdrop is released inside the window", async () => {
    await page.viewport(1280, 800);
    await using _screen = await render(
      <AppRouteModal label="Settings">
        <CommitOnBlurField onCommit={() => undefined} />
      </AppRouteModal>,
      { router: "/settings/general" },
    );
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect.element(settings).toHaveFocus();
    const field = page
      .getByRole("textbox", { name: "Instructions" })
      .element()
      .getBoundingClientRect();
    const popup = settings.element().getBoundingClientRect();
    const frame = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const mouse = (type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number) =>
      cdp().send("Input.dispatchMouseEvent", {
        type,
        x: frame.left + x,
        y: frame.top + y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });

    await mouse("mousePressed", popup.left / 2, popup.top + popup.height / 2);
    await mouse("mouseMoved", field.left + 4, field.top + field.height / 2);
    await mouse("mouseReleased", field.left + 4, field.top + field.height / 2);

    await expect.element(settings).toHaveAttribute("data-open");
  });

  it("clears a 52px native titlebar at lg width", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1200, 900);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    Object.defineProperty(navigator, "windowControlsOverlay", {
      configurable: true,
      value: {
        visible: true,
        getTitlebarAreaRect: () => new DOMRect(0, 0, 1087, 52),
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });
    using _overlay = {
      [Symbol.dispose]: () => Reflect.deleteProperty(navigator, "windowControlsOverlay"),
    };
    await using _screen = await render(<AppRouteModal label="Settings">Settings</AppRouteModal>, {
      router: "/settings/general",
    });

    const dialog = page.getByRole("dialog", { name: "Settings" });
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(52);
  });
});
