import { EnvironmentId } from "@t3tools/contracts";
import type { EnvironmentConnectionPresentation } from "@t3tools/client-runtime/connection";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { ComposerBannerStack } from "./ComposerBannerStack";
import { ComposerSurface } from "./ComposerSurface";
import { useSystemComposerBanners } from "./useSystemComposerBanners";

const { retry } = vi.hoisted(() => ({ retry: vi.fn().mockResolvedValue(undefined) }));

vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => retry }));
vi.mock("../../connection/catalog", () => ({ environmentCatalog: { retryNow: {} } }));

const environmentId = EnvironmentId.make("local");

function Harness({
  phase,
  error = null,
  label = "Local Cox",
}: {
  phase: EnvironmentConnectionPresentation["phase"];
  error?: string | null;
  label?: string;
}) {
  const banners = useSystemComposerBanners({
    activeEnvironment: null,
    activeEnvironmentUnavailable: phase !== "connected",
    activeEnvironmentUnavailableState: {
      environmentId,
      label,
      connection: { phase, error, traceId: null },
    },
    activeThreadEnvironmentId: environmentId,
    serverConfig: null,
    hasMultipleRegisteredEnvironments: false,
  });
  return (
    <ComposerSurface.Shell>
      <ComposerBannerStack items={banners} />
    </ComposerSurface.Shell>
  );
}

function testLanguage(language: "en" | "zh") {
  setLanguagePreference(language);
  return {
    [Symbol.dispose]() {
      setLanguagePreference("system");
      vi.clearAllMocks();
    },
  };
}

it("does not mislabel the initial connection as an unavailable server", async () => {
  using _language = testLanguage("en");
  await using screen = await render(<Harness phase="connecting" />, { router: false });
  await expect.element(screen.getByText("Connecting to the server...")).toBeVisible();
  expect(
    screen.container.querySelector("[data-slot=composer-banner]")?.getAttribute("data-variant"),
  ).toBe("info");
  await expect.element(screen.getByRole("button", { name: "Reconnect" })).toBeDisabled();
});

it("localizes automatic reconnection, exposes the failure and retries the right environment", async () => {
  using _language = testLanguage("zh");
  await using screen = await render(<Harness phase="reconnecting" error="WebSocket closed" />, {
    router: false,
  });
  await expect
    .element(screen.getByText("连接已中断，正在自动重连。草稿会留在输入框里，需要你自己再发送。"))
    .toBeVisible();
  await expect.element(screen.getByText("WebSocket closed")).toBeVisible();
  await screen.getByRole("button", { name: "重新连接" }).click();
  expect(retry).toHaveBeenCalledExactlyOnceWith(environmentId);
  await screen.rerender(<Harness phase="connected" />);
  expect(screen.container.querySelector("[data-slot=composer-banner]")).toBeNull();
});

it.each([
  ["offline", "浏览器报告网络离线，连接已暂停。"],
  ["error", "无法连接服务器，请确认 Cox 正在运行。"],
  ["unsupported", "客户端与服务端不兼容，请刷新页面或更新 Cox。"],
] as const)("distinguishes %s from automatic reconnection", async (phase, message) => {
  using _language = testLanguage("zh");
  await using screen = await render(<Harness phase={phase} />, { router: false });
  await expect.element(screen.getByText(message)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "重新连接" })).toBeVisible();
});

it.each([
  ["en", "connecting", "Connecting to the server..."],
  ["en", "error", "Unable to connect to the server. Check that Cox is running."],
  ["zh", "connecting", "正在连接服务器…"],
  ["zh", "error", "无法连接服务器，请确认 Cox 正在运行。"],
] as const)(
  "does not call a remote server local in %s while %s",
  async (language, phase, message) => {
    using _language = testLanguage(language);
    await using screen = await render(<Harness phase={phase} label="Studio Mac" />, {
      router: false,
    });
    await expect.element(screen.getByText(message)).toBeVisible();
    expect(screen.container.textContent).not.toMatch(/local|本地/i);
  },
);

it("wraps a Chinese notice beside the reconnect action on a narrow phone with one details control", async () => {
  using _language = testLanguage("zh");
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 844);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await using screen = await render(
    <Harness phase="reconnecting" error="WebSocket closed" label="本地 Cox" />,
    { router: false },
  );
  const message = "连接已中断，正在自动重连。草稿会留在输入框里，需要你自己再发送。";
  const title = screen.getByText(message);
  await expect.element(title).toBeVisible();
  const details = screen.getByRole("button", { name: "提示详情" });
  await expect.element(details).toBeVisible();
  expect(details.length).toBe(1);
  const reconnect = screen.getByRole("button", { name: "重新连接" });
  await expect.element(reconnect).toBeVisible();
  const banner = screen.container.querySelector("[data-slot=composer-banner]");
  expect(banner).not.toBeNull();
  const bannerRect = banner!.getBoundingClientRect();
  const titleRect = title.element().getBoundingClientRect();
  const buttonRect = reconnect.element().getBoundingClientRect();
  expect(titleRect.height).toBeGreaterThan(32);
  expect(buttonRect.width).toBeGreaterThan(0);
  expect(buttonRect.left).toBeGreaterThanOrEqual(titleRect.right - 0.5);
  expect(buttonRect.top).toBeLessThan(titleRect.bottom);
  expect(buttonRect.bottom).toBeGreaterThan(titleRect.top);
  expect(buttonRect.left).toBeGreaterThanOrEqual(bannerRect.left);
  expect(buttonRect.right).toBeLessThanOrEqual(bannerRect.right);
  expect(buttonRect.right).toBeLessThanOrEqual(window.innerWidth);
  await page.screenshot({ path: "../../../../../.omo/evidence/task-12-reconnect-zh-mobile.png" });
  await reconnect.click();
  expect(retry).toHaveBeenCalledExactlyOnceWith(environmentId);
  await userEvent.hover(details);
  const popup = page.getByRole("dialog", { name: "提示详情" });
  await expect.element(popup).toBeVisible();
  await expect.element(popup.getByText("WebSocket closed")).toBeVisible();
});

it("keeps a long desktop notice on one line with one details control", async () => {
  using _language = testLanguage("zh");
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1024, 800);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const error = `WebSocket closed: ${"upstream reset while reconnecting ".repeat(12).trim()}`;
  await using screen = await render(<Harness phase="reconnecting" error={error} />, {
    router: false,
  });
  const message = "连接已中断，正在自动重连。草稿会留在输入框里，需要你自己再发送。";
  const title = screen.getByText(message);
  await expect.element(title).toBeVisible();
  await expect.element(screen.getByText(error)).toBeVisible();
  const details = screen.getByRole("button", { name: "提示详情" });
  await expect.element(details).toBeVisible();
  expect(details.length).toBe(1);
  expect(title.element().getBoundingClientRect().height).toBeLessThan(32);
  await userEvent.hover(details);
  const popup = page.getByRole("dialog", { name: "提示详情" });
  await expect.element(popup).toBeVisible();
  await expect.element(popup.getByText(error)).toBeVisible();
});
