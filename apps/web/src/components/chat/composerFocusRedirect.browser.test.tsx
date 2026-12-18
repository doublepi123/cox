import { expect, it } from "vite-plus/test";

import { shouldTypeToFocusComposer } from "./composerFocusRedirect";

it("lets a single supplementary Unicode letter start a chat draft", () => {
  const event = new KeyboardEvent("keydown", { key: "😀", bubbles: true });
  expect(shouldTypeToFocusComposer(event)).toBe(true);
});
