import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  ForgejoComment,
  ForgejoCommit,
  ForgejoPullRequest,
  forgejoChangeRequest,
  forgejoCommit,
  forgejoComment,
} from "./forgejoPullRequestJson.ts";

const decodeForgejoComment = Schema.decodeSync(ForgejoComment);
const decodeCommit = Schema.decodeUnknownEffect(ForgejoCommit);
const decodePullRequest = Schema.decodeUnknownEffect(ForgejoPullRequest);

it.effect("keeps the Git author of a commit with no linked Forgejo account", () =>
  Effect.gen(function* () {
    const commit = yield* decodeCommit({
      sha: "abc123",
      author: null,
      commit: {
        message: "Greeting\n\nBody",
        author: { name: "  Ada Lovelace  " },
        committer: { date: "2026-01-02T03:04:05Z" },
      },
      parents: [],
    });

    expect(forgejoCommit(commit).authors).toEqual([
      { login: "Ada Lovelace", name: "Ada Lovelace", avatarUrl: null },
    ]);
  }),
);

describe("forgejoComment", () => {
  const createdAt = "2026-10-10T19:52:40Z";
  const comment = (updatedAt: string | null | undefined) =>
    forgejoComment(
      decodeForgejoComment({
        id: 29061,
        body: "Performance: five rounds complete",
        user: { login: "forgejo-actions" },
        created_at: createdAt,
        ...(updatedAt === undefined ? {} : { updated_at: updatedAt }),
      }),
    );

  it.each([undefined, null, createdAt, "2026-10-10T19:52:40.000Z"])(
    "reads no edit from an updated_at of %s",
    (updatedAt) => {
      const mapped = comment(updatedAt);
      assert.strictEqual(mapped.createdAt, "2026-10-10T19:52:40.000Z");
      assert.isUndefined(mapped.editedAt);
    },
  );

  it("reads a later updated_at as an edit, in UTC milliseconds", () => {
    const mapped = comment("2026-10-10T20:04:50Z");
    assert.strictEqual(mapped.id, "29061");
    assert.strictEqual(mapped.author?.login, "forgejo-actions");
    assert.strictEqual(mapped.editedAt, "2026-10-10T20:04:50.000Z");
  });
});

it.effect("ignores null entries in requested_reviewers", () =>
  Effect.gen(function* () {
    const pr = yield* decodePullRequest({
      number: 209,
      title: "WIP: example",
      body: "",
      html_url: "https://forge.example/owner/repo/pulls/209",
      user: { login: "alice" },
      state: "open",
      merged: false,
      head: { ref: "feat", sha: "head-sha", repo: null },
      base: { ref: "main", sha: "base-sha", repo: null },
      created_at: "2026-12-16T00:00:00Z",
      updated_at: "2026-12-16T23:45:07Z",
      closed_at: null,
      merged_at: null,
      labels: [],
      requested_reviewers: [null, { login: "bob" }],
    });

    expect(forgejoChangeRequest(pr).reviewRequestLogins).toEqual(["bob"]);
  }),
);
