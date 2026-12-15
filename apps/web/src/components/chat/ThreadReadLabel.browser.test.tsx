import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { ThreadReadLabel } from "./TimelineWorkEntryRow";

const title = "مراجعة خطة الترحيل";

it.each([false, true])(
  "keeps a right-to-left thread title's opening words in a Read thread row (linked: %s)",
  async (linked) => {
    await using screen = await render(
      <ThreadReadLabel
        linked={linked}
        label={{
          environmentId: EnvironmentId.make("environment-local"),
          threadId: ThreadId.make("thread-read"),
          title,
          prefix: "Read",
          text: `Read “${title}”`,
        }}
      />,
    );
    await expect.element(screen.getByText(title, { exact: true })).toHaveAttribute("dir", "rtl");
  },
);
