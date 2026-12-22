import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { subscribeToApplicationWakeups } from "../../connection/platform";
import { setLanguagePreference } from "../../i18n";
import { MobileConnectionBanner } from "./MobileConnectionBanner";
import "../../index.css";

function testLanguage(language: "en" | "zh") {
  setLanguagePreference(language);
  return {
    [Symbol.dispose]() {
      setLanguagePreference("system");
    },
  };
}

it("keeps one localized connection indicator on mobile as the connection recovers", async () => {
  using _language = testLanguage("zh");
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 844);
  const reasons: string[] = [];
  const unsubscribe = subscribeToApplicationWakeups((reason) => reasons.push(reason));
  await using screen = await render(
    <MobileConnectionBanner reconnecting syncing localConnectionBannerVisible={false} />,
  );
  try {
    await expect.element(screen.getByText("正在重新连接", { exact: true })).toBeVisible();

    await screen.rerender(
      <MobileConnectionBanner reconnecting syncing localConnectionBannerVisible />,
    );
    expect(screen.container.querySelector('[role="status"]')).toBeNull();

    await screen.rerender(
      <MobileConnectionBanner reconnecting={false} syncing localConnectionBannerVisible={false} />,
    );
    await expect.element(screen.getByText("正在同步错过的消息…", { exact: true })).toBeVisible();
    await screen.getByRole("button", { name: "立即重试" }).click();
    expect(reasons).toContain("network-changed");

    await screen.rerender(
      <MobileConnectionBanner reconnecting syncing localConnectionBannerVisible={false} />,
    );
    await expect.element(screen.getByText("正在重新连接", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByText("正在同步错过的消息…", { exact: true }))
      .not.toBeInTheDocument();

    await screen.rerender(
      <MobileConnectionBanner
        reconnecting={false}
        syncing={false}
        localConnectionBannerVisible={false}
      />,
    );
    await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  } finally {
    unsubscribe();
    await page.viewport(viewport.width, viewport.height);
  }
});

it("keeps the catch-up status mobile-only", async () => {
  using _language = testLanguage("en");
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 844);
  await using screen = await render(
    <MobileConnectionBanner reconnecting={false} syncing localConnectionBannerVisible={false} />,
  );
  try {
    await expect
      .element(screen.getByText("Syncing missed events...", { exact: true }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Retry now" })).toBeVisible();
    await page.screenshot({ path: "../../../../../.omo/evidence/task-12-reconnecting-mobile.png" });
    await page.viewport(1280, 800);
    await expect
      .element(screen.getByText("Syncing missed events...", { exact: true }))
      .not.toBeVisible();
    await page.screenshot({
      path: "../../../../../.omo/evidence/task-12-reconnecting-desktop.png",
    });
  } finally {
    await page.viewport(viewport.width, viewport.height);
  }
});
