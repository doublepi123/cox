import { expect, it } from "vite-plus/test";

import {
  fileChangeInspectorPaths,
  formatFileChangeLine,
  labelNamesFile,
} from "./V2ItemInspector.logic";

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

it("recognizes a file named in a wrapped row label without repeating the path", () => {
  expect(labelNamesFile("src/a.ts", "/repo/src/a.ts")).toBe(true);
  expect(labelNamesFile("Open /repo/src/a.ts", "/repo/src/a.ts")).toBe(true);
  expect(labelNamesFile("Open src/a.ts in editor", "/repo/src/a.ts")).toBe(true);
  expect(labelNamesFile("other.ts", "/repo/src/a.ts")).toBe(false);
});
