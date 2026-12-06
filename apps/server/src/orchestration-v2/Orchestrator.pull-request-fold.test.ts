import { assert, it } from "@effect/vitest";
import type { ThreadPullRequestLink, ThreadPullRequestWatch } from "@t3tools/contracts";

import { foldDuplicatesInto } from "./Orchestrator.ts";

const at = "2026-12-04T12:00:00.000Z";
const watch: ThreadPullRequestWatch = {
  startedAt: at,
  headSha: "abc123",
  failedChecks: [],
  passed: false,
  passedChecks: [],
  remarksThrough: at,
  remarkIds: [],
  conflicting: false,
  wakes: 0,
};
// GitLab names every repository on `gitlab.com`, so a link stored under its SSH host spelling
// and one stored under the web host compare equal.
const link = (
  host: string,
  repository: string,
  overrides: Partial<ThreadPullRequestLink> = {},
): ThreadPullRequestLink => ({
  host,
  repository,
  number: 49038,
  url: `https://${host}/${repository}/-/merge_requests/49038`,
  source: "manual",
  linkedAt: at,
  snapshot: null,
  stack: null,
  ...overrides,
});

it("keeps a visible, watched duplicate over a dismissed first link", () => {
  const dismissed = link("altssh.gitlab.com", "pingdotgg/t3code", {
    source: "stack-dismissed",
  });
  const visible = link("gitlab.com", "pingdotgg/t3code", { watch });
  const other = link("gitlab.com", "pingdotgg/other");

  const folded = foldDuplicatesInto(dismissed, [dismissed, other, visible]);

  assert.strictEqual(folded.existing, visible);
  assert.deepEqual(folded.links, [visible, other]);
});

it("moves a duplicate's watch onto the first visible link", () => {
  const first = link("altssh.gitlab.com", "pingdotgg/t3code");
  const watched = link("gitlab.com", "pingdotgg/t3code", { watch });

  const folded = foldDuplicatesInto(first, [first, watched]);

  assert.deepEqual(folded.links, [{ ...first, watch }]);
  assert.strictEqual(folded.existing, folded.links[0]);
});
