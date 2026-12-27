import type { DesktopBrowserLinkStatus } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";

import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { LinkedChromeButton } from "./LinkedChromeButton";

function englishLanguage() {
  setLanguagePreference("en");
  return { [Symbol.dispose]: () => setLanguagePreference("system") };
}

const setup = {
  endpoint: "http://127.0.0.1:5555/cox-browser-link",
  pairingCode: "one-time-code",
};

function bridge(overrides: Record<string, unknown> = {}) {
  return {
    startBrowserLink: vi.fn(async () => setup),
    browserLinkStatus: vi.fn(async (): Promise<DesktopBrowserLinkStatus> => ({
      paired: false,
      origin: null,
    })),
    revokeBrowserLink: vi.fn(async () => {}),
    openBrowserLinkExtensionFolder: vi.fn(async () => {}),
    ...overrides,
  };
}

it("shows setup steps, copies endpoint and code, and resets status after revoke", async () => {
  using _language = englishLanguage();
  using writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const desktop = bridge();
  using _bridge = stubGlobal("coxDesktop", desktop);
  await using screen = await render(<LinkedChromeButton threadId="thread" />);

  await screen.getByRole("button", { name: "Linked Chrome" }).click();
  const dialog = page.getByRole("dialog", { name: "Linked Chrome" });
  await expect.element(dialog).toBeVisible();
  await expect.element(page.getByRole("status")).toHaveTextContent("Not paired.");
  await expect.element(page.getByRole("heading", { name: "Setup steps" })).toBeVisible();
  await expect
    .element(
      page.getByText(
        "Same-origin continuation is off by default. When you turn it on in the Cox Linked Browser popup, Cox can keep working in this tab after navigating within the same origin. Sign-in state and cookies are not shared with other origins or pages.",
      ),
    )
    .toBeVisible();

  await page.getByRole("button", { name: "Generate pairing code" }).click();
  const endpoint = page.getByRole("textbox", { name: "Cox endpoint" });
  const code = page.getByRole("textbox", { name: "One-time code" });
  await expect.element(endpoint).toHaveValue(setup.endpoint);
  await expect.element(code).toHaveValue(setup.pairingCode);
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent("Waiting for Chrome to pair with this one-time code.");

  await page.getByRole("button", { name: "Copy Cox endpoint" }).click();
  await expect.element(page.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(writeText).toHaveBeenLastCalledWith(setup.endpoint);

  await page.getByRole("button", { name: "Copy one-time code" }).click();
  await expect.element(page.getByRole("button", { name: "Copy Cox endpoint" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(writeText).toHaveBeenLastCalledWith(setup.pairingCode);

  await page.getByRole("button", { name: "Show extension folder" }).click();
  expect(desktop.openBrowserLinkExtensionFolder).toHaveBeenCalledWith("thread");

  await page.getByRole("button", { name: "Revoke Chrome link" }).click();
  expect(desktop.revokeBrowserLink).toHaveBeenCalledWith("thread");
  await expect.element(page.getByRole("textbox", { name: "Cox endpoint" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("status")).toHaveTextContent("Not paired.");
  await expect.element(page.getByText("Chrome link reset.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Generate pairing code" })).toBeVisible();
});

it("clears the pairing code after pairing and polls only while the dialog is open", async () => {
  using _language = englishLanguage();
  using _timers = fakeTimers();
  let current: DesktopBrowserLinkStatus = { paired: false, origin: null };
  const status = vi.fn(async () => current);
  const desktop = bridge({ browserLinkStatus: status });
  using _bridge = stubGlobal("coxDesktop", desktop);
  await using screen = await render(<LinkedChromeButton threadId="thread" />);

  await screen.getByRole("button", { name: "Linked Chrome" }).click();
  const dialog = page.getByRole("dialog", { name: "Linked Chrome" });
  await expect.element(dialog).toBeVisible();
  await expect.element(page.getByRole("status")).toHaveTextContent("Not paired.");
  await act(async () => {});
  expect(status).toHaveBeenCalledTimes(1);

  await page.getByRole("button", { name: "Generate pairing code" }).click();
  await expect.element(page.getByRole("textbox", { name: "One-time code" })).toBeVisible();

  current = { paired: true, origin: null };
  await act(() => vi.advanceTimersByTimeAsync(1_200));
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent(
      "Paired. Select your tab in Chrome, then choose Share this tab from the Cox Linked Browser extension.",
    );
  await expect
    .element(page.getByRole("textbox", { name: "One-time code" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText("Setup steps")).not.toBeInTheDocument();

  current = { paired: true, origin: "https://example.test" };
  await act(() => vi.advanceTimersByTimeAsync(1_200));
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent("Shared Chrome site: https://example.test");
  await expect
    .element(
      page.getByText(
        "Only the selected tab and its shared site origin are available to Cox. Other origins and pages remain private.",
      ),
    )
    .toBeVisible();

  await page.getByRole("button", { name: "Close" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await act(async () => {});
  const callsAfterClose = status.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(3_600));
  expect(status).toHaveBeenCalledTimes(callsAfterClose);
  expect(desktop.revokeBrowserLink).not.toHaveBeenCalled();
});

it("cancels a pending pairing code when the dialog closes", async () => {
  using _language = englishLanguage();
  const desktop = bridge();
  using _bridge = stubGlobal("coxDesktop", desktop);
  await using screen = await render(<LinkedChromeButton threadId="thread" />);

  await screen.getByRole("button", { name: "Linked Chrome" }).click();
  await page.getByRole("button", { name: "Generate pairing code" }).click();
  await expect.element(page.getByRole("textbox", { name: "Cox endpoint" })).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await expect.element(page.getByRole("dialog", { name: "Linked Chrome" })).not.toBeInTheDocument();
  expect(desktop.revokeBrowserLink).toHaveBeenCalledWith("thread");

  await screen.getByRole("button", { name: "Linked Chrome" }).click();
  await expect.element(page.getByRole("dialog", { name: "Linked Chrome" })).toBeVisible();
  await expect.element(page.getByRole("textbox", { name: "Cox endpoint" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("status")).toHaveTextContent("Not paired.");
});

it("surfaces failures and cancellation without leaving the dialog busy", async () => {
  using _language = englishLanguage();
  using _writeText = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValueOnce(new DOMException("Clipboard access denied", "NotAllowedError"));
  const startBrowserLink = vi
    .fn<() => Promise<typeof setup | null>>()
    .mockRejectedValueOnce(new Error("Open Linked Chrome from the active Cox thread."))
    .mockResolvedValueOnce(null)
    .mockResolvedValue(setup);
  const desktop = bridge({
    startBrowserLink,
    browserLinkStatus: vi.fn(async () => {
      throw new Error("status unavailable");
    }),
    openBrowserLinkExtensionFolder: vi.fn(async () => {
      throw new Error("The extension folder is missing.");
    }),
  });
  using _bridge = stubGlobal("coxDesktop", desktop);
  await using screen = await render(<LinkedChromeButton threadId="thread" />);

  await screen.getByRole("button", { name: "Linked Chrome" }).click();
  await expect.element(page.getByText("Could not check Linked Chrome status.")).toBeVisible();

  await page.getByRole("button", { name: "Generate pairing code" }).click();
  await expect
    .element(page.getByText("Open Linked Chrome from the active Cox thread."))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Generate pairing code" })).toBeEnabled();

  await page.getByRole("button", { name: "Generate pairing code" }).click();
  await expect.element(page.getByText("Pairing was cancelled.")).toBeVisible();
  await expect.element(page.getByRole("textbox", { name: "Cox endpoint" })).not.toBeInTheDocument();

  await page.getByRole("button", { name: "Generate pairing code" }).click();
  await expect.element(page.getByRole("textbox", { name: "Cox endpoint" })).toBeVisible();
  await page.getByRole("button", { name: "Copy Cox endpoint" }).click();
  await expect.element(page.getByText("Failed to copy Cox endpoint")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Copy Cox endpoint" })).toBeVisible();

  await page.getByRole("button", { name: "Show extension folder" }).click();
  await expect.element(page.getByText("The extension folder is missing.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Show extension folder" })).toBeEnabled();
});

it("uses a split button that opens the browser in one click and Linked Chrome from the menu", async () => {
  using _language = englishLanguage();
  const desktop = bridge();
  using _bridge = stubGlobal("coxDesktop", desktop);
  const onToggle = vi.fn();
  const view = (open: boolean, opening: boolean) => (
    <LinkedChromeButton
      threadId="thread"
      browserToggle={{ open, opening, shortcutLabel: "Ctrl+J", onToggle }}
    />
  );
  await using screen = await render(view(false, false));

  const browser = screen.getByRole("button", { name: "Browser" });
  const menu = screen.getByRole("button", { name: "Linked Chrome" });
  await expect.element(browser).toBeVisible();
  await expect.element(menu).toBeVisible();
  expect(menu.all()).toHaveLength(1);

  await browser.click();
  expect(onToggle).toHaveBeenCalledTimes(1);
  expect(page.getByRole("dialog", { name: "Linked Chrome" })).not.toBeInTheDocument();

  await screen.rerender(view(true, true));
  await expect.element(browser).toBeDisabled();
  await expect.element(browser).toHaveAttribute("aria-pressed", "true");
  await expect.element(browser).toHaveAttribute("aria-busy", "true");
  await browser.click({ force: true });
  expect(onToggle).toHaveBeenCalledTimes(1);

  await menu.click();
  await page.getByRole("menuitem", { name: "Linked Chrome" }).click();
  await expect.element(page.getByRole("dialog", { name: "Linked Chrome" })).toBeVisible();
  expect(onToggle).toHaveBeenCalledTimes(1);
});

it("offers local Chrome pairing without exposing the code until manual fallback", async () => {
  using _language = englishLanguage();
  const startLocalBrowserLink = vi.fn(async () => ({ ...setup, localPair: true }));
  const desktop = bridge({ startLocalBrowserLink });
  using _bridge = stubGlobal("coxDesktop", desktop);
  await using screen = await render(<LinkedChromeButton threadId="thread" />);
  await screen.getByRole("button", { name: "Linked Chrome" }).click();
  await page.getByRole("button", { name: "Pair with local Chrome" }).click();
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent(
      "Open Cox Linked Browser in Chrome within five minutes. Choose Trust and pair with local Cox the first time. Share a tab separately.",
    );
  expect(startLocalBrowserLink).toHaveBeenCalledWith("thread");
  expect(desktop.startBrowserLink).not.toHaveBeenCalled();
  expect(document.querySelector('input[aria-label="One-time code"]')).toBeNull();
  await page.getByRole("button", { name: "Use a pairing code instead" }).click();
  await expect
    .element(page.getByRole("textbox", { name: "One-time code" }))
    .toHaveValue(setup.pairingCode);
  await page.getByRole("button", { name: "Revoke Chrome link" }).click();
  expect(desktop.revokeBrowserLink).toHaveBeenCalledWith("thread");
});

it("offers retry after a local request expires without exposing the expired code", async () => {
  using _language = englishLanguage();
  using _timers = fakeTimers();
  let pending = true;
  const desktop = bridge({
    startLocalBrowserLink: async () => ({ ...setup, localPair: true }),
    browserLinkStatus: async () => ({ paired: false, origin: null, localPairPending: pending }),
  });
  using _bridge = stubGlobal("coxDesktop", desktop);
  await using screen = await render(<LinkedChromeButton threadId="thread" />);
  await screen.getByRole("button", { name: "Linked Chrome" }).click();
  await page.getByRole("button", { name: "Pair with local Chrome" }).click();
  await expect
    .element(page.getByRole("button", { name: "Use a pairing code instead" }))
    .toBeVisible();
  pending = false;
  await act(() => vi.advanceTimersByTimeAsync(1200));
  await expect
    .element(page.getByText("Local pairing ended. Start again to reconnect."))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Pair with local Chrome" })).toBeVisible();
  expect(document.querySelector('input[aria-label="One-time code"]')).toBeNull();
});
