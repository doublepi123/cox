import { expect, it } from "vite-plus/test";

import { fileChangeInspectorPaths, formatFileChangeLine } from "./V2ItemInspector.logic";

it("names both absolute paths of a renamed file", () => {
  expect(
    formatFileChangeLine(
      { operation: "update", path: "/repo/src/new-name.ts", oldPath: "/repo/src/old-name.ts" },
      "/repo",
    ),
  ).toBe("update /repo/src/old-name.ts → /repo/src/new-name.ts");
});

it("shows a single edit as one absolute path", () => {
  expect(
    fileChangeInspectorPaths(
      { fileName: "src/a.ts", changes: [{ operation: "update", path: "src/a.ts" }] },
      "/repo",
    ),
  ).toEqual({ filePath: "/repo/src/a.ts", lines: [] });
});
