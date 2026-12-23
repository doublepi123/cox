import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import type { BrowserHistoryEntry } from "~/browserHistoryStore";

import { render } from "../../../test/render";
import { PreviewEmptyState, PreviewEmptyStateContent } from "./PreviewEmptyState";
import { mergeServers, type PreviewableServer } from "./useDiscoveredLocalServers";

const THREAD_REF = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
} as const;

const LAST_VISITED_AT = 1_767_268_800_000;

interface HarnessProps {
  readonly servers?: ReadonlyArray<PreviewableServer>;
  readonly recentEntries?: ReadonlyArray<BrowserHistoryEntry>;
  readonly disabled?: boolean;
  readonly dir?: "ltr" | "rtl";
  readonly height?: number;
  readonly onOpenUrl?: (url: string) => void;
  readonly onRemoveRecent?: (url: string) => void;
  readonly onFocusAddress?: (input: HTMLInputElement | null) => void;
}

function Harness({
  servers,
  recentEntries = [],
  disabled = false,
  dir,
  height = 260,
  onOpenUrl = () => {},
  onRemoveRecent = () => {},
  onFocusAddress = () => {},
}: HarnessProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const focusAddress = () => {
    inputRef.current?.focus();
    inputRef.current?.select();
    onFocusAddress(inputRef.current);
  };
  const shared = {
    threadRef: THREAD_REF,
    recentEntries,
    disabled,
    onFocusAddress: focusAddress,
    onRemoveRecent,
    onOpenUrl,
  };
  return (
    <div dir={dir}>
      <input ref={inputRef} aria-label="Address" />
      <div style={{ width: 390, height, maxWidth: "100%" }}>
        {servers === undefined ? (
          <PreviewEmptyState {...shared} environmentId={THREAD_REF.environmentId} />
        ) : (
          <PreviewEmptyStateContent {...shared} servers={servers} />
        )}
      </div>
    </div>
  );
}

function server(overrides: Partial<PreviewableServer> = {}): PreviewableServer {
  const port = overrides.port ?? 5173;
  const host = overrides.host ?? "localhost";
  const url = overrides.url ?? `http://${host}:${port}`;
  return {
    host,
    port,
    url,
    requestedUrl: url,
    processName: "vite",
    pid: 123,
    terminal: null,
    source: "scanner",
    ...overrides,
  };
}

function historyEntry(
  url: string,
  overrides: Partial<BrowserHistoryEntry> = {},
): BrowserHistoryEntry {
  return {
    url,
    lastVisitedAt: LAST_VISITED_AT,
    ...overrides,
  };
}

async function usePhoneViewport() {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 640);
  return { [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height) };
}

describe("PreviewEmptyState", () => {
  it("focuses the real address bar from the start page without adding another input", async () => {
    await using _viewport = await usePhoneViewport();
    const onFocusAddress = vi.fn();
    await using screen = await render(<Harness onFocusAddress={onFocusAddress} />);

    expect(screen.container.querySelectorAll("input")).toHaveLength(1);
    const button = screen.getByRole("button", { name: "Search or enter URL" });
    await expect.element(button).toBeEnabled();
    await expect.element(screen.getByText("No preview yet")).toBeVisible();
    await expect.element(screen.getByText(/run a dev script/)).toBeVisible();

    await userEvent.click(button);
    await expect.element(screen.getByRole("textbox", { name: "Address" })).toHaveFocus();
    expect(onFocusAddress).toHaveBeenCalledOnce();
  });

  it("shows live local servers before recent history and opens the chosen URL", async () => {
    await using _viewport = await usePhoneViewport();
    const servers = mergeServers({
      scanner: [
        server({ port: 5173, processName: "vite", requestedUrl: "http://localhost:5173" }),
        server({ port: 3000, processName: null, requestedUrl: "http://localhost:3000" }),
      ],
      configuredUrls: ["http://localhost:3000"],
    });
    const onOpenUrl = vi.fn();
    await using screen = await render(
      <Harness
        servers={servers}
        recentEntries={[historyEntry("http://example.com/docs", { title: "Docs" })]}
        onOpenUrl={onOpenUrl}
      />,
    );

    expect(
      screen
        .getByRole("heading")
        .elements()
        .map((heading) => heading.textContent),
    ).toEqual(["Local servers", "Recently used"]);
    await expect.element(screen.getByText("Listening")).toBeVisible();
    expect(
      screen
        .getByRole("button", { name: /localhost:/ })
        .elements()
        .map((button) => button.textContent),
    ).toEqual([
      expect.stringContaining("localhost:3000"),
      expect.stringContaining("localhost:5173"),
    ]);

    await userEvent.click(screen.getByRole("button", { name: /localhost:3000/ }));
    expect(onOpenUrl).toHaveBeenCalledWith("http://localhost:3000");

    await userEvent.click(screen.getByRole("button", { name: /localhost:5173/ }));
    expect(onOpenUrl).toHaveBeenCalledWith("http://localhost:5173");

    await userEvent.click(screen.getByRole("button", { name: /Docs/ }));
    expect(onOpenUrl).toHaveBeenCalledWith("http://example.com/docs");
  });

  it("limits history to eight valid entries and truncates long rows in both directions", async () => {
    await using _viewport = await usePhoneViewport();
    const longTitle =
      "A very long project title that would otherwise push every control off the narrow phone screen";
    const longPath = `/${"very-long-path-segment/".repeat(8)}finish`;
    const rtlTitle = "مستندات المشروع";
    const entries: BrowserHistoryEntry[] = [
      historyEntry(`http://localhost:5173${longPath}`, { title: longTitle }),
      historyEntry("http://example.com/arabic", { title: rtlTitle }),
      historyEntry("not a url", { title: "Invalid" }),
      ...Array.from({ length: 8 }, (_, index) =>
        historyEntry(`http://example.com/page-${index}`, { title: `Page ${index}` }),
      ),
    ];

    await using screen = await render(<Harness servers={[]} recentEntries={entries} dir="rtl" />);

    const removeButtons = screen
      .getByRole("button", { name: /^Remove .* from history$/ })
      .elements();
    expect(removeButtons).toHaveLength(8);
    expect(screen.getByText("Invalid").query()).toBeNull();

    const title = screen.getByText(longTitle).element();
    expect(getComputedStyle(title).overflowX).toBe("hidden");
    expect(getComputedStyle(title).whiteSpace).toBe("nowrap");
    expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);

    const url = screen.getByText(/very-long-path-segment/).element();
    expect(getComputedStyle(url).overflowX).toBe("hidden");
    expect(url.scrollWidth).toBeGreaterThan(url.clientWidth);

    const rtl = screen.getByText(rtlTitle).element();
    expect(rtl.getAttribute("dir")).toBe("rtl");

    const frame = screen.container.querySelector<HTMLElement>('[dir="rtl"] > div')!;
    const firstCard = removeButtons[0]!.closest(".group")!;
    const removeRect = removeButtons[0]!.getBoundingClientRect();
    expect(removeRect.height).toBeGreaterThanOrEqual(44);
    expect(removeRect.width).toBeGreaterThanOrEqual(44);
    expect(removeRect.left).toBeLessThan(firstCard.getBoundingClientRect().left + 40);
    expect(frame.scrollWidth).toBeLessThanOrEqual(frame.clientWidth);
  });

  it("removes history from touch without opening the URL and exposes the action to keyboard", async () => {
    await using _viewport = await usePhoneViewport();
    const onOpenUrl = vi.fn();
    const onRemoveRecent = vi.fn();
    const entry = historyEntry("http://localhost:5173/dashboard?mode=test#results", {
      title: "Dashboard",
    });
    await using screen = await render(
      <Harness
        servers={[]}
        recentEntries={[entry]}
        onOpenUrl={onOpenUrl}
        onRemoveRecent={onRemoveRecent}
      />,
    );

    const remove = screen.getByRole("button", {
      name: "Remove localhost:5173/dashboard?mode=test#results from history",
    });
    const element = remove.element();
    const rect = element.getBoundingClientRect();
    expect(rect.width).toBeGreaterThanOrEqual(44);
    expect(rect.height).toBeGreaterThanOrEqual(44);
    expect(getComputedStyle(element).opacity).toBe("1");

    await userEvent.click(remove);
    expect(onRemoveRecent).toHaveBeenCalledWith(entry.url);
    expect(onOpenUrl).not.toHaveBeenCalled();

    const open = screen.getByText("Dashboard").element().closest("button")!;
    await userEvent.click(open);
    expect(onOpenUrl).toHaveBeenCalledWith(entry.url);

    onOpenUrl.mockClear();
    onRemoveRecent.mockClear();
    open.focus();
    await userEvent.tab();
    await expect.element(remove).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onRemoveRecent).toHaveBeenCalledWith(entry.url);
    expect(onOpenUrl).not.toHaveBeenCalled();
  });

  it("disables navigation and the focus action while the stream has no control", async () => {
    await using _viewport = await usePhoneViewport();
    const onOpenUrl = vi.fn();
    const onRemoveRecent = vi.fn();
    const onFocusAddress = vi.fn();
    const onEntry = historyEntry("http://example.com/docs", { title: "Docs" });
    await using screen = await render(
      <Harness
        servers={[server({ port: 3000, processName: "vite" })]}
        recentEntries={[onEntry]}
        disabled
        onOpenUrl={onOpenUrl}
        onRemoveRecent={onRemoveRecent}
        onFocusAddress={onFocusAddress}
      />,
    );

    const serverButton = screen.getByRole("button", { name: /localhost:3000/ });
    const openButton = screen.getByRole("button", { name: /Docs/ });
    await expect.element(serverButton).toBeDisabled();
    await expect.element(openButton).toBeDisabled();
    (serverButton.element() as HTMLButtonElement).click();
    (openButton.element() as HTMLButtonElement).click();
    expect(onOpenUrl).not.toHaveBeenCalled();

    const remove = screen.getByRole("button", { name: /Remove .* from history/ });
    await expect.element(remove).toBeEnabled();
    await userEvent.click(remove);
    expect(onRemoveRecent).toHaveBeenCalledWith(onEntry.url);
    expect(onOpenUrl).not.toHaveBeenCalled();

    await screen.rerender(
      <Harness servers={[]} recentEntries={[]} disabled onFocusAddress={onFocusAddress} />,
    );
    const cta = screen.getByRole("button", { name: "Search or enter URL" });
    await expect.element(cta).toBeDisabled();
    (cta.element() as HTMLButtonElement).click();
    expect(onFocusAddress).not.toHaveBeenCalled();
  });

  it("scrolls vertically on short screens for both the start page and lists", async () => {
    await using _viewport = await usePhoneViewport();
    await using screen = await render(<Harness servers={[]} height={180} />);
    const findScroller = () =>
      [...screen.container.querySelectorAll<HTMLElement>("div")].find(
        (element) => getComputedStyle(element).overflowY === "auto",
      );

    const emptyScroller = findScroller();
    expect(emptyScroller).toBeDefined();
    expect(emptyScroller!.scrollHeight).toBeGreaterThan(emptyScroller!.clientHeight);
    emptyScroller!.scrollTop = 40;
    expect(emptyScroller!.scrollTop).toBeGreaterThan(0);

    await screen.rerender(
      <Harness
        servers={Array.from({ length: 4 }, (_, index) =>
          server({ port: 3000 + index, processName: `server-${index}` }),
        )}
        recentEntries={Array.from({ length: 8 }, (_, index) =>
          historyEntry(`http://example.com/page-${index}`, { title: `Page ${index}` }),
        )}
        height={180}
      />,
    );
    const listScroller = findScroller();
    expect(listScroller).toBeDefined();
    expect(listScroller!.scrollHeight).toBeGreaterThan(listScroller!.clientHeight);
    listScroller!.scrollTop = 60;
    expect(listScroller!.scrollTop).toBeGreaterThan(0);
  });
});
