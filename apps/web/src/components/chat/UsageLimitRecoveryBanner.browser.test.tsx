import { RunId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { usageLimitRecoveryBannerItem } from "./UsageLimitRecoveryBanner";

it("shows Saving only on the action that was clicked", async () => {
  let finish!: () => void;
  const item = usageLimitRecoveryBannerItem({
    runId: RunId.make("run-limit"),
    errorCode: null,
    resetAt: "2099-01-01T00:00:00.000Z",
    stoppedAt: "2026-01-01T00:00:00.000Z",
    settled: false,
    requestPending: false,
    snoozedUntil: null,
    recovery: null,
    isRetry: false,
    timestampFormat: "24-hour",
    onChange: () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  });
  await using _screen = await render(<div>{item.actions}</div>, { router: false });
  await userEvent.click(page.getByRole("button", { name: "Snooze until reset" }));
  await expect.element(page.getByRole("button", { name: "Saving..." })).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Resume at reset" })).toBeDisabled();
  finish();
  await expect.element(page.getByRole("button", { name: "Snooze until reset" })).toBeEnabled();
});
