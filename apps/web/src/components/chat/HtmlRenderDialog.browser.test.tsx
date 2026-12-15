import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { HtmlRenderDialog } from "./HtmlRenderDialog";

it("keeps a right-to-left title's opening words under the expanded render", async () => {
  const title = "لوحة نتائج الاختبار الأسبوعية";
  await using _screen = await render(
    <HtmlRenderDialog src="data:text/html,<p>hi</p>" title={title} onClose={() => {}} />,
  );
  await expect
    .element(page.getByRole("dialog").getByText(title, { exact: true }))
    .toHaveAttribute("dir", "rtl");
});
