import { expect, it } from "vite-plus/test";

import { shouldTypeToFocusComposer } from "./composerFocusRedirect";
import { render } from "../../../test/render";
import { ApprovalText } from "./ApprovalText";
import { shouldRefocusComposerOnWindowFocus } from "../ChatView.logic";

it.each([true, false])(
  "keeps Space in keyboard-focused approval details (shift=%s)",
  async (shiftKey) => {
    await using screen = await render(<ApprovalText text={"line\n".repeat(80)} />);
    const box = screen.container.querySelector<HTMLElement>("code[data-approval-detail]")!;
    box.focus();
    let redirect: boolean | undefined;
    box.addEventListener(
      "keydown",
      (event) => {
        redirect = shouldTypeToFocusComposer(event);
      },
      { once: true },
    );
    box.dispatchEvent(
      new KeyboardEvent("keydown", { key: " ", code: "Space", shiftKey, bubbles: true }),
    );
    expect(redirect).toBe(false);
    if (box.matches(":focus-visible")) expect(shouldRefocusComposerOnWindowFocus(box)).toBe(false);
  },
);

it("lets a single supplementary Unicode letter start a chat draft", () => {
  const event = new KeyboardEvent("keydown", { key: "😀", bubbles: true });
  expect(shouldTypeToFocusComposer(event)).toBe(true);
});
