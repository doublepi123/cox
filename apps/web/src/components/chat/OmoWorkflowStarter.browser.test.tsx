import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { OmoWorkflowStarter } from "./OmoWorkflowStarter";

it("prepends the OmO workflow trigger to the chat draft without sending it", async () => {
  const submit = vi.fn();
  const existing = "Check for missing tests.\nUpdate the example.";
  function ComposerFixture() {
    const [draft, setDraft] = useState(existing);
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit(draft);
        }}
      >
        <OmoWorkflowStarter onEditDraft={setDraft} />
        <textarea aria-label="Draft" value={draft} readOnly />
        <button type="submit">Send</button>
      </form>
    );
  }
  await using screen = await render(<ComposerFixture />);
  await screen.getByRole("button", { name: "Start a parallel workflow" }).click();
  await screen.getByRole("button", { name: "Start a parallel workflow" }).click();
  await expect
    .element(screen.getByRole("textbox", { name: "Draft" }))
    .toHaveValue(`mass ulw ${existing}`);
  expect(submit).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Send" }).click();
  expect(submit).toHaveBeenCalledExactlyOnceWith(`mass ulw ${existing}`);
});
