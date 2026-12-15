import { describe, expect, it } from "vite-plus/test";

import { buildFileTreePathUpdates } from "./fileTreePathReconciliation";

describe("buildFileTreePathUpdates", () => {
  it("removes a folder once and skips the paths inside it", () => {
    expect(
      buildFileTreePathUpdates(["src/", "src/a/", "src/a/b/", "src/a/c.ts"], ["src/"]),
    ).toEqual([{ type: "remove", path: "src/a/", recursive: true }]);
  });

  it("adds parents before children and keeps input order within a depth", () => {
    expect(buildFileTreePathUpdates([], ["src/a/b.ts", "src/a/", "lib/", "src/"])).toEqual([
      { type: "add", path: "lib/" },
      { type: "add", path: "src/" },
      { type: "add", path: "src/a/" },
      { type: "add", path: "src/a/b.ts" },
    ]);
  });
});
