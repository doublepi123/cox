import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { setLanguagePreference } from "~/i18n";
import { PullRequestBaseBranch } from "./PullRequestBaseBranch";

it("formats the commits-behind count using the selected app locale", async () => {
  setLanguagePreference("zh");
  using _locale = { [Symbol.dispose]: () => setLanguagePreference("system") };
  using format = vi.spyOn(Intl, "NumberFormat");
  await using screen = await render(
    <PullRequestBaseBranch
      baseBranch="main"
      freshness={{ behindBy: 1234, methods: [] }}
      stacked={false}
      pending={false}
      onUpdate={() => {}}
    />,
  );
  await expect.element(screen.getByRole("button", { name: /1,234 commits/ })).toBeVisible();
  expect(format).toHaveBeenCalledWith("zh");
});
