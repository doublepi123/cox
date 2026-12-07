import { parseNewThreadLink } from "@t3tools/client-runtime/prompt-links";
import { expect, it, vi } from "vite-plus/test";

import { promptLinkFor } from "./copyPromptLink";

function atLocalOrigin(body: () => void) {
  vi.stubGlobal("window", { location: { origin: "http://127.0.0.1:4773" } });
  try {
    body();
  } finally {
    vi.unstubAllGlobals();
  }
}

it("offers no link when the receiver has no visible prompt", () => {
  atLocalOrigin(() => {
    expect(promptLinkFor(" \u200b\u2060 ")).toBeNull();
  });
});

it("links to a prompt with visible text and reports hidden characters on receipt", () => {
  atLocalOrigin(() => {
    const link = promptLinkFor("Fix\u200b the bug");
    expect(link).not.toBeNull();
    expect(parseNewThreadLink(new URL(link!).search)).toMatchObject({
      ok: true,
      value: { prompt: { text: "Fix the bug", hiddenCharacters: 1 } },
    });
  });
});
