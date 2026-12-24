import { expect, it } from "vite-plus/test";
import * as Option from "effect/Option";

import { mergeSavedDraftAttachments, readSavedDrafts } from "./savedDrafts.ts";

it("reads each saved draft apart so one unreadable draft does not hide the rest", () => {
  const result = readSavedDrafts(
    {
      drafts: { first: "one", broken: 1 },
      unreadableDrafts: [{ key: "repair", draft: 2 }],
    },
    (draft) => (typeof draft === "string" ? Option.some(draft) : Option.none()),
  );
  expect(result.drafts).toEqual([["first", "one"]]);
  expect(result.unreadableDrafts).toEqual([
    { key: "broken", draft: 1 },
    { key: "repair", draft: 2 },
  ]);
  expect(mergeSavedDraftAttachments([{ id: "a" }], [{ id: "a" }, { id: "b" }])).toEqual([
    { id: "a" },
    { id: "b" },
  ]);
});
