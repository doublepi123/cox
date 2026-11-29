import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { DiffStatLabel } from "./DiffStatLabel";

it("announces singular and plural diff counts", () => {
  expect(renderToStaticMarkup(<DiffStatLabel additions={1} deletions={1} />)).toContain(
    'aria-label="1 addition, 1 deletion"',
  );
  expect(renderToStaticMarkup(<DiffStatLabel additions={0} deletions={2} />)).toContain(
    'aria-label="0 additions, 2 deletions"',
  );
});
