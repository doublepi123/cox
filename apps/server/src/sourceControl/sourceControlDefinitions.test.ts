import { expect, it } from "@effect/vitest";

import {
  changeRequestsClosedBy,
  isChangeRequestCloseCommand,
  sourceControlDefinitions,
} from "./sourceControlDefinitions.ts";

it("offers only Cox source control providers", () => {
  expect(sourceControlDefinitions.definitions.map(({ kind }) => kind)).toEqual([
    "github",
    "gitlab",
    "gitcafe",
    "forgejo",
    "bitbucket",
    "bitbucket-data-center",
    "azure-devops",
  ]);
});

it("detects host CLI commands that close or merge change requests", () => {
  expect(isChangeRequestCloseCommand("gh pr merge 19 --squash")).toBe(true);
  expect(isChangeRequestCloseCommand("cafe pr merge 7 --squash")).toBe(true);
  expect(isChangeRequestCloseCommand("git status")).toBe(false);
});

it.each([
  ['/bin/zsh -lc "gh pr merge 19" > "merge.log"', [19]],
  [`/bin/zsh -lc 'gh pr merge 19' > 'merge.log'`, [19]],
  ["gh pr merge --squash --subject=2026 42", [42]],
  ['gh pr merge --squash --subject="2026" 42', [42]],
  ["gh pr merge --body=https://github.com/o/r/pull/20 19", [19]],
  ['az repos pr update --id="19" --title "20" --status completed', [19]],
  ["gh pr close https://github.com/o/r/pull/19 && gh pr merge 20", [19, 20]],
  ["glab mr merge https://gitlab.com/o/r/-/merge_requests/7", [7]],
  ["gh pr merge --squash", "any"],
  [`/bin/zsh -lc "gh pr merge --squash --body \\"Closes #19 because it's done\\""`, "any"],
  [`/bin/bash -lc "gh pr merge --squash --body \\"Closes #19 it's done"'!"'`, "any"],
  [`/bin/bash -lc "gh pr merge --body \\"Fix for \\"19 42"`, [42]],
  [`/bin/zsh -lc "gh pr merge --subject \\"Revert \\\\\\"#19 fix\\\\\\": don't panic\\" 42"`, [42]],
] as const)("matches the change request named by %s", (command, numbers) => {
  const selected = changeRequestsClosedBy(command);
  expect(selected === "any" ? selected : [...selected]).toEqual(numbers);
});

it.each([
  "gitlab.com/acme/projects/core/repos/web",
  "gitlab.acme.test/acme/projects/core/repos/web",
  "code.acme.test/acme/projects/core/repos/web",
])("keeps the GitLab repository %s below a project named projects", (key) => {
  expect(sourceControlDefinitions.canonicalRepositoryKey(key)).toBe(key);
});
