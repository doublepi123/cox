import { expect, it } from "vite-plus/test";

import { patchFiles } from "./patchFile.ts";

it("summarizes MCP pull request diffs with annotations, modes, binary and quoting", () => {
  const patch = [
    "diff --git a/empty b/empty\nnew file mode 100644\n",
    "diff --git a/gone b/gone\ndeleted file mode 100644\n",
    "diff --git a/run b/run\nold mode 100644\nnew mode 100755\n",
    "diff --git a/old b/new\nsimilarity index 100%\nrename from old\nrename to new\n",
    "diff --git a/logo b/logo\nBinary files a/logo and b/logo differ\n",
    "diff --git a/sp ace b/sp ace\n--- a/sp ace\n+++ b/sp ace\n@@ -0,0 +1 @@\n+x\n",
    "diff --git a/old.csv b/new.csv\nrename from old.csv\nrename to new.csv\n--- a/old.csv\n+++ b/new.csv\n",
  ].join("");
  expect(
    patchFiles(patch, [
      { path: "new.csv", additions: 12, deletions: 3 },
      { path: "unknown file", additions: 0, deletions: 0 },
    ]),
  ).toBe(
    [
      "0\t0\tempty (created)",
      "0\t0\tgone (deleted)",
      "0\t0\trun (mode 100644 => 100755)",
      "0\t0\told => new",
      "-\t-\tlogo (binary)",
      "1\t0\tsp ace",
      "12\t3\told.csv => new.csv (not in the patch)",
      "?\t?\tunknown file (not in the patch)",
    ].join("\n"),
  );
});
