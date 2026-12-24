import { expect, it } from "vite-plus/test";

import { plainTypedText } from "./typedText.ts";

it("undoes phone smart punctuation only for a single typed character", () => {
  expect(plainTypedText("--port-", "--port–")).toBe("--port--");
  expect(plainTypedText("say ", "say “")).toBe('say "');
  expect(plainTypedText("it", "it’s")).toBe("it’s");
  expect(plainTypedText("", "“pasted”")).toBe("“pasted”");
});
