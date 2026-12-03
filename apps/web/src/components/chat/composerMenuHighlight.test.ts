import { describe, expect, it } from "vite-plus/test";

import {
  resolveComposerMenuActiveItemId,
  shouldKeepComposerMenuHighlight,
} from "./composerMenuHighlight";

describe("resolveComposerMenuActiveItemId", () => {
  it("clears the active result while async results are empty and resolves against restored results", () => {
    const search = {
      highlightedItemId: "second",
      currentSearchKey: "path:src",
      highlightedSearchKey: "path:src",
    };
    const cleared = resolveComposerMenuActiveItemId({ ...search, items: [] });
    expect(cleared).toBeNull();
    expect(
      resolveComposerMenuActiveItemId({
        ...search,
        highlightedItemId: cleared,
        items: [{ id: "new-result" }, { id: "second" }],
      }),
    ).toBe("new-result");
  });
});

describe("shouldKeepComposerMenuHighlight", () => {
  it("does not persist a kept result as the highlight for a new search", () => {
    expect(
      shouldKeepComposerMenuHighlight({
        highlightedItemId: "old-result",
        currentSearchKey: "mention:caf",
        highlightedSearchKey: "mention:notes",
        activeItemId: "old-result",
      }),
    ).toBe(false);
  });

  it("keeps a user highlight while the search still matches", () => {
    expect(
      shouldKeepComposerMenuHighlight({
        highlightedItemId: "second-result",
        currentSearchKey: "mention:notes",
        highlightedSearchKey: "mention:notes",
        activeItemId: "second-result",
      }),
    ).toBe(true);
  });
});
